<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use Brain\Monkey\Functions;
use HWE_Abandoned_Carts_Activity as Activity;
use HWE_Abandoned_Carts_Privacy as Privacy;
use HWE_Abandoned_Carts_Retention as Retention;
use HWE_Abandoned_Carts_Schema as Schema;
use HWE_Abandoned_Carts_Settings as Settings;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/** Arranque, ajustes, tablas, purga y privacidad. */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class MaintenanceTest extends AbandonedCartsTestCase
{
    public function testWithoutWooCommerceItDoesNotStart(): void
    {
        \HWE_Abandoned_Carts::boot();
        $this->assertFalse(has_filter('hwe_control_center_schema', [Settings::class, 'schema']));
        $this->assertCount(1, $this->logged);
    }

    // ── Ajustes ───────────────────────────────────────────────────────────

    public function testTheSettingsFillTheReservedGroupAndAreNotPublic(): void
    {
        $schema = Settings::schema(['abandoned_carts' => ['type' => 'group', 'children' => []]]);
        $fields = $schema['abandoned_carts']['children'];
        $this->assertSame(['threshold_hours', 'retention_months'], array_keys($fields));
        $this->assertSame([false, false], array_column($fields, 'public'));
        $this->assertSame(['brand' => []], Settings::schema(['brand' => []]), 'Sin el grupo reservado no añade nada.');
    }

    #[DataProvider('storedSettings')]
    public function testSettingsAreReadWithinTheirLimits(mixed $hours, int $expectedHours, mixed $months, int $expectedMonths): void
    {
        $this->loadOwnFile('mu-plugins/hwe-control-center/Storage.php');
        $this->config = ['abandoned_carts' => ['threshold_hours' => $hours, 'retention_months' => $months]];
        $this->assertSame($expectedHours, Settings::thresholdHours());
        $this->assertSame($expectedHours * 3600, Settings::thresholdSeconds());
        $this->assertSame($expectedMonths, Settings::retentionMonths());
    }

    /** @return iterable<string,array<int,mixed>> */
    public static function storedSettings(): iterable
    {
        yield 'guardados' => ['48', 48, '6', 6];
        yield 'por debajo' => ['0', 1, '0', 0];
        yield 'por encima' => ['999', 168, '999', 120];
        yield 'negativos' => ['-5', 1, '-1', 24];
        yield 'vacíos' => ['', 24, '', 24];
    }

    // ── Tablas ────────────────────────────────────────────────────────────

    public function testTheTablesAreInstalledOnceAndTheStartDateIsKept(): void
    {
        $runs = 0;
        Functions\when('get_transient')->justReturn(false);
        Functions\when('dbDelta')->alias(function (string $sql) use (&$runs): array {
            $runs++;
            $this->assertStringContainsString('UNIQUE KEY open_key (open_key)', $sql);
            return [];
        });
        $this->assertNull(Schema::recordingSince());
        Schema::maybeInstall();
        Schema::maybeInstall();
        $this->assertSame(1, $runs);
        $this->assertSame(self::START, Schema::recordingSince());

        $this->now += self::DAY;
        $this->options[Schema::DB_VERSION_OPTION] = '0';
        Schema::maybeInstall();
        $this->assertSame(2, $runs);
        $this->assertSame(self::START, Schema::recordingSince(), 'Una actualización no mueve el inicio.');
    }

    public function testAFailedInstallIsRetriedAfterAPause(): void
    {
        $runs = 0;
        $pause = [];
        Functions\when('dbDelta')->alias(function () use (&$runs): array {
            $runs++;
            return [];
        });
        Functions\when('get_transient')->alias(function (string $name) use (&$pause): mixed {
            return $pause[$name] ?? false;
        });
        Functions\when('set_transient')->alias(function (string $name, mixed $value, int $ttl) use (&$pause): bool {
            $this->assertSame(300, $ttl);
            $pause[$name] = $value;
            return true;
        });

        $this->db->tablesExist = false;
        Schema::maybeInstall();
        Schema::maybeInstall();
        $this->assertSame(1, $runs, 'Durante la pausa no se repite.');
        $this->assertCount(1, $this->logged);
        $this->assertNull(Schema::recordingSince());
        $this->assertArrayNotHasKey(Schema::DB_VERSION_OPTION, $this->options);

        $pause = [];
        $this->db->tablesExist = true;
        Schema::maybeInstall();
        $this->assertSame(2, $runs);
        $this->assertSame(self::START, Schema::recordingSince());
        $this->assertSame(Schema::DB_VERSION, $this->options[Schema::DB_VERSION_OPTION]);
    }

    // ── Purga ─────────────────────────────────────────────────────────────

    public function testThePurgeDeletesOldCartsAndTheirItems(): void
    {
        $this->config = [];
        $limit = (int) strtotime('-24 months', $this->now);
        $old = $this->db->seed(['last_activity_at' => $this->at($limit - 1)]);
        $kept = $this->db->seed(['last_activity_at' => $this->at($limit)]);
        $this->db->items = [['cart_id' => $old], ['cart_id' => $kept]];

        Retention::purge();
        $this->assertSame([$kept], array_keys($this->db->carts));
        $this->assertSame([['cart_id' => $kept]], $this->db->items);
    }

    public function testThePurgeGoesOnBeyondOneBatch(): void
    {
        for ($i = 0; $i < Retention::BATCH + 3; $i++) {
            $this->db->seed(['last_activity_at' => '2020-01-01 00:00:00']);
        }
        Retention::purge();
        $this->assertSame([], $this->db->carts);
    }

    public function testZeroMonthsKeepsEverything(): void
    {
        $this->loadOwnFile('mu-plugins/hwe-control-center/Storage.php');
        $this->config = ['abandoned_carts' => ['retention_months' => '0']];
        $this->db->seed(['last_activity_at' => '2001-01-01 00:00:00']);
        Retention::purge();
        $this->assertCount(1, $this->db->carts);
    }

    public function testTheDailyTaskIsScheduledOnce(): void
    {
        $scheduled = [];
        Functions\when('wp_next_scheduled')->alias(static fn (string $hook) => in_array($hook, $scheduled, true));
        Functions\when('wp_schedule_event')->alias(static function (int $at, string $every, string $hook) use (&$scheduled): bool {
            self::assertSame('daily', $every);
            $scheduled[] = $hook;
            return true;
        });
        Functions\when('wp_next_scheduled')->alias(static function (string $hook) use (&$scheduled): bool {
            return in_array($hook, $scheduled, true);
        });
        Retention::schedule();
        Retention::schedule();
        $this->assertSame([Retention::HOOK], $scheduled);

        Functions\expect('wp_clear_scheduled_hook')->once()->with(Retention::HOOK);
        Retention::unschedule();
    }

    // ── Privacidad ────────────────────────────────────────────────────────

    public function testTheEraserRunsBeforeTheOneOfWooCommerce(): void
    {
        $erasers = Privacy::registerEraser(['woocommerce-customer-orders' => ['callback' => 'x']]);
        $this->assertSame(Privacy::ERASER_ID, array_key_first($erasers));
        $this->assertCount(2, $erasers);
    }

    public function testErasingCutsTheLinkAndKeepsTheTotals(): void
    {
        Functions\when('get_user_by')->justReturn(false);
        $this->add(5, 1, 33.0);
        $this->checkout($order = $this->order(70, 'ana@example.com'));
        $key = $this->row()['cart_key'];

        $result = Privacy::erasePersonalData('ana@example.com');

        $this->assertSame(['items_removed' => true, 'items_retained' => false, 'messages' => [], 'done' => true], $result);
        $row = $this->row();
        $this->assertNotSame($key, $row['cart_key']);
        $this->assertNull($row['open_key']);
        $this->assertNull($row['order_id']);
        $this->assertSame('', $order->get_meta('_hwe_cart_id'));
        $this->assertSame('33.0000', $row['value']);
    }

    public function testDeletingAnAccountDetachesItsCartsAndAllItsOrders(): void
    {
        $this->session = '42';
        $this->loggedIn = true;
        $this->add(5);
        for ($i = 0; $i < 60; $i++) {
            $id = $this->db->seed(['order_id' => 100 + $i, 'purchased_at' => '2027-01-01 00:00:00']);
            $this->order(100 + $i, 'ana@example.com', null, 42)->meta['_hwe_cart_id'] = (string) $id;
        }
        $foreign = $this->db->seed(['order_id' => 500]);
        $this->order(500, 'luis@example.com', null, 43)->meta['_hwe_cart_id'] = (string) $foreign;

        Privacy::onDeleteUser(42);

        $this->assertNotContains(Activity::keyFor('42'), array_column($this->db->carts, 'cart_key'));
        $this->assertSame([500], array_values(array_filter(array_column($this->db->carts, 'order_id'))));
        $this->assertSame((string) $foreign, $this->orders[500]->get_meta('_hwe_cart_id'));
    }

    public function testAFailedErasureIsNotReportedAsDone(): void
    {
        Functions\when('get_user_by')->justReturn((object) ['ID' => 42]);
        $this->db->down = true;
        $result = Privacy::erasePersonalData('ana@example.com');
        $this->assertTrue($result['items_retained']);
        $this->assertNotSame([], $result['messages']);
    }
}
