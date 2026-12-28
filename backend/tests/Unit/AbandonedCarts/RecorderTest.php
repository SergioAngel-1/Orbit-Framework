<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use Brain\Monkey\Filters;
use HWE_Abandoned_Carts_Recorder as Recorder;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/** Qué se registra de un carrito, cuándo y cuándo no. */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class RecorderTest extends AbandonedCartsTestCase
{
    public function testAddingAProductOpensARowWithItsSnapshot(): void
    {
        $this->coupons = ['promo'];
        $this->add(5, 2, 100.0, 19.0);

        $row = $this->row();
        $this->assertSame($row['cart_key'], $row['open_key']);
        $this->assertSame($this->at(self::START), $row['created_at']);
        $this->assertSame($this->at(self::START), $row['last_activity_at']);
        $this->assertSame('119.0000', $row['value'], 'Con impuestos y ya descontado el cupón.');
        $this->assertSame(2, $row['items_count']);
        $this->assertSame(1, $row['has_coupon']);
        $this->assertSame('COP', $row['currency']);
        $this->assertSame(0, $row['is_customer']);
        $this->assertSame(
            [['cart_id' => 1, 'product_id' => 5, 'variation_id' => 0, 'quantity' => 2, 'total' => '119.0000']],
            $this->db->items
        );
    }

    public function testTheKeyDoesNotRevealTheSession(): void
    {
        $this->add(5);
        $key = $this->row()['cart_key'];
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $key);
        $this->assertNotSame(hash('sha256', $this->session), $key, 'Un hash sin sal se puede deshacer probando ids.');
    }

    public function testLinesOfTheSameProductAreAddedUp(): void
    {
        $this->cart = [
            'a' => ['product_id' => 5, 'variation_id' => 9, 'quantity' => 1, 'line_total' => 10.0, 'line_tax' => 0.0],
            'b' => ['product_id' => 5, 'variation_id' => 9, 'quantity' => 2, 'line_total' => 20.0, 'line_tax' => 0.0],
        ];
        $this->request('POST', 'cart/update-item', Recorder::markChanged(...));

        $this->assertCount(1, $this->db->items);
        $this->assertSame(3, $this->db->items[0]['quantity']);
        $this->assertSame('30.0000', $this->db->items[0]['total']);
    }

    public function testActivityMovesTheClockAndKeepsTheLongestPause(): void
    {
        $this->add(5);
        $this->now += 30 * self::HOUR;
        $this->add(6);
        $this->now += self::HOUR;
        $this->add(7);

        $row = $this->row();
        $this->assertSame($this->at($this->now), $row['last_activity_at']);
        $this->assertSame(30 * self::HOUR, $row['max_gap']);
        $this->assertSame($this->at(self::START), $row['created_at']);
    }

    public function testEveryCartHookIsListenedTo(): void
    {
        foreach ([
            'woocommerce_add_to_cart', 'woocommerce_cart_item_removed', 'woocommerce_cart_item_restored',
            'woocommerce_cart_item_set_quantity', 'woocommerce_applied_coupon', 'woocommerce_removed_coupon',
        ] as $hook) {
            $this->assertNotFalse(has_action($hook, [Recorder::class, 'markChanged']), $hook);
        }
        $this->assertNotFalse(has_action('woocommerce_before_cart_emptied', [Recorder::class, 'markEmptied']));
    }

    public function testTheWriteGoesAfterWooCommerceSavesTheSession(): void
    {
        $request = new \WP_REST_Request([], [], '/wc/store/v1/cart/add-item');
        $request->set_method('POST');
        Recorder::onRequestStart(null, null, $request);
        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1]];
        Recorder::markChanged();

        $this->assertSame([], $this->db->writes, 'Nada se escribe hasta el final.');
        $this->assertGreaterThan(20, has_action('shutdown', [Recorder::class, 'flush']));
    }

    public function testSeveralChangesInARequestAreOneWrite(): void
    {
        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1, 'line_total' => 1.0]];
        $this->request('POST', 'cart/add-item', static function (): void {
            Recorder::markChanged();
            Recorder::markChanged();
            Recorder::markChanged();
        });
        $this->assertCount(1, preg_grep('/^UPDATE/', $this->db->writes));
        Recorder::flush();
        $this->assertCount(1, preg_grep('/^UPDATE/', $this->db->writes), 'Un segundo shutdown no repite.');
    }

    /** WooCommerce dispara hooks también al leer: normaliza cantidades o suelta un cupón caducado. */
    #[DataProvider('silentRequests')]
    public function testAReadNeverWrites(string $method, string $path): void
    {
        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1]];
        $this->request($method, $path, static function (): void {
            Recorder::markChanged();
            Recorder::markEmptied();
        });
        $this->assertSame([], $this->db->writes);
    }

    /** @return iterable<string,array{0:string,1:string}> */
    public static function silentRequests(): iterable
    {
        yield 'leer el carrito' => ['GET', 'cart'];
        yield 'leer el checkout' => ['GET', 'checkout'];
        yield 'otra ruta de escritura' => ['POST', 'products/reviews'];
        yield 'una ruta que solo empieza igual' => ['POST', 'cartography'];
    }

    public function testHooksOutsideTheStoreApiAreIgnored(): void
    {
        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1]];
        Recorder::markChanged();
        Recorder::flush();
        $this->assertSame([], $this->db->writes);
    }

    public function testEmptyingKeepsTheLastSnapshotAndNotesWhen(): void
    {
        $this->add(5, 2, 50.0);
        $this->now += self::HOUR;
        $this->removeAll();

        $row = $this->row();
        $this->assertSame($this->at($this->now), $row['emptied_at']);
        $this->assertSame('50.0000', $row['value']);
        $this->assertSame(2, $row['items_count']);
        $this->assertCount(1, $this->db->items);

        $this->add(6, 1, 7.0);
        $row = $this->row();
        $this->assertNull($row['emptied_at'], 'Volver a añadir lo limpia.');
        $this->assertSame('7.0000', $row['value']);
        $this->assertSame([6], array_column($this->db->items, 'product_id'));
    }

    public function testEmptyingTheWholeCartCountsOnlyIfItHadProducts(): void
    {
        $this->add(5);
        $empty = function (): void {
            Recorder::markEmptied();
            $this->cart = [];
        };
        $this->request('DELETE', 'cart/items', $empty);
        $emptied = $this->row()['emptied_at'];
        $this->assertNotNull($emptied);

        $this->now += self::HOUR;
        $this->request('DELETE', 'cart/items', $empty);
        $this->assertSame($emptied, $this->row()['last_activity_at'], 'Vaciar un carrito vacío no es actividad.');
    }

    public function testAnEmptyCartDoesNotOpenARow(): void
    {
        $this->removeAll();
        $this->assertSame([], $this->db->carts);
    }

    public function testTwoSimultaneousRequestsShareTheRow(): void
    {
        $key = \HWE_Abandoned_Carts_Activity::keyFor($this->session);
        // La otra petición abre la fila entre la búsqueda y la inserción de esta.
        $this->db->beforeInsert = fn () => $this->db->seed([
            'cart_key' => $key, 'open_key' => $key,
            'created_at' => $this->at($this->now), 'last_activity_at' => $this->at($this->now),
        ]);
        $this->add(5, 1, 12.0);

        $this->assertSame('12.0000', $this->row()['value']);
        $this->assertSame([], $this->logged);
    }

    public function testAfterThirtyDaysTheNextActivityIsAnotherAttempt(): void
    {
        $this->add(5);
        $this->now += 30 * self::DAY;
        $this->add(6);
        $this->assertCount(1, $this->db->carts, 'A los 30 días justos sigue siendo el mismo.');

        $this->now += 30 * self::DAY + 1;
        $this->add(7);
        $this->assertCount(2, $this->db->carts);
        $this->assertNull($this->db->carts[1]['open_key']);
        $this->assertSame('abandoned', $this->outcome($this->db->carts[1]));
        $this->assertSame(0, $this->db->carts[2]['max_gap']);
    }

    public function testStaffCartsAreNotRecorded(): void
    {
        $this->staff = true;
        $this->add(5);
        $this->event('checkout');
        $this->checkout($order = $this->order(70));
        $this->assertSame([], $this->db->carts);
        $this->assertSame('', $order->get_meta('_hwe_cart_id'));
    }

    public function testTheInstanceCanLeaveACartOutButNeverAddStaff(): void
    {
        $answer = false;
        Filters\expectApplied('hwe_abandoned_carts_track')->andReturnUsing(
            static function (bool $track, int $userId, string $scope) use (&$answer): mixed {
                self::assertSame([true, 7, 'norte'], [$track, $userId, $scope]);
                return $answer;
            }
        );
        $this->loggedIn = true;
        $this->scope = 'norte';
        $this->add(5);
        $this->assertSame([], $this->db->carts);

        $answer = true;
        $this->staff = true;
        $this->add(5);
        $this->assertSame([], $this->db->carts, 'El filtro solo quita: quien administra no cuenta nunca.');

        $this->staff = false;
        $this->add(5);
        $this->assertCount(1, $this->db->carts);
    }

    /** Tiendas por host: el BFF confirma que esa tienda puede medir. Sin su señal, no se registra. */
    public function testAStoreIsOnlyRecordedWhenTheFrontendSaysItMayBeMeasured(): void
    {
        $this->scope = 'norte';
        $this->measured = false;
        $this->add(5);
        $this->event('checkout');
        $this->request('POST', 'checkout', fn () => \HWE_Abandoned_Carts_Orders::onOrderPlaced($this->order(70)));
        $this->assertSame([], $this->db->writes);

        $this->measured = true;
        $this->add(5);
        $this->assertSame('norte', $this->row()['scope']);
    }

    public function testTheMainStoreNeedsNoSignal(): void
    {
        $this->add(5);
        $this->assertSame('', $this->row()['scope']);
    }

    public function testACustomerSessionIsMarkedAndStaysMarked(): void
    {
        $this->loggedIn = true;
        $this->add(5);
        $this->loggedIn = false;
        $this->add(6);
        $this->assertSame(1, $this->row()['is_customer']);
    }

    // ── Eventos y cabeceras del BFF ───────────────────────────────────────

    public function testTheCheckoutEventIsNotedOnceAndIsActivity(): void
    {
        $this->add(5);
        $this->now += self::HOUR;
        $this->event('checkout');
        $first = $this->at($this->now);
        $this->now += self::HOUR;
        $this->event('checkout');

        $row = $this->row();
        $this->assertSame($first, $row['checkout_at']);
        $this->assertSame($this->at($this->now), $row['last_activity_at']);
    }

    public function testTheCheckoutEventOpensARowOnlyWithProducts(): void
    {
        $this->event('checkout');
        $this->assertSame([], $this->db->carts);

        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1, 'line_total' => 3.0]];
        $this->event('checkout');
        $this->assertSame($this->at($this->now), $this->row()['checkout_at']);
    }

    public function testTheCheckoutEventOnAnEmptiedCartIsNotActivity(): void
    {
        $this->add(5);
        $this->removeAll();
        $before = $this->row();
        $this->now += self::HOUR;
        $this->event('checkout');
        $this->assertSame($before, $this->row());
    }

    public function testAFailedReadWithAnEventDoesNotCount(): void
    {
        require_once dirname(__DIR__, 2) . '/Stubs/wp-error.php';
        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1]];
        $this->request('GET', 'cart', null, ['X-HWE-Cart-Event' => 'checkout'], new \WP_Error('x', 'x'));
        $this->assertSame([], $this->db->writes);
    }

    public function testAGuestCartDiscardedAtLoginIsExcludedAndClosed(): void
    {
        $this->add(5);
        $this->now += self::HOUR;
        $this->event('discarded');

        $row = $this->row();
        $this->assertSame('login', $row['excluded']);
        $this->assertNull($row['open_key']);
        $this->assertSame($this->at(self::START), $row['last_activity_at']);
    }

    /** El pedido ya vació el carrito: al iniciar sesión no se pierde nada y el abandono es real. */
    public function testAnUnpaidOrderIsNotDiscardedAtLogin(): void
    {
        $this->add(5);
        $this->cart = [];
        $this->event('discarded');

        $row = $this->row();
        $this->assertNull($row['excluded']);
        $this->assertNotNull($row['open_key']);
    }

    public function testDiscardedIsIgnoredOnAnAccountCart(): void
    {
        $this->session = '42';
        $this->add(5);
        $this->event('discarded');
        $this->assertNull($this->row()['excluded']);
        $this->assertNotNull($this->row()['open_key']);
    }

    public function testUnknownEventsAreIgnored(): void
    {
        $this->add(5);
        $writes = $this->db->writes;
        $this->event('comprado');
        $this->assertSame($writes, $this->db->writes);
    }

    public function testDeviceAndSourceAreThoseOfTheStart(): void
    {
        $this->add(5, headers: ['X-HWE-Cart-Device' => 'mobile', 'X-HWE-Cart-Source' => 'utm;google;cpc;oto%C3%B1o%3B1']);
        $this->add(6, headers: ['X-HWE-Cart-Device' => 'desktop', 'X-HWE-Cart-Source' => 'typein;(direct);;']);

        $row = $this->row();
        $this->assertSame('mobile', $row['device']);
        $this->assertSame(
            ['utm', 'google', 'cpc', 'otoño;1'],
            [$row['source_type'], $row['source'], $row['medium'], $row['campaign']]
        );
    }

    public function testALateSourceFillsAnEmptyOneWithoutMixing(): void
    {
        $this->add(5);
        $this->add(6, headers: ['X-HWE-Cart-Source' => 'organic;google;;']);
        $this->add(7, headers: ['X-HWE-Cart-Source' => 'utm;meta;social;oferta']);
        $row = $this->row();
        $this->assertSame(['organic', 'google', null, null], [$row['source_type'], $row['source'], $row['medium'], $row['campaign']]);
    }

    #[DataProvider('invalidSources')]
    public function testInvalidHeadersAreIgnored(string $source): void
    {
        $this->add(5, headers: ['X-HWE-Cart-Device' => 'nevera', 'X-HWE-Cart-Source' => $source]);
        $row = $this->row();
        $this->assertNull($row['device']);
        $this->assertNull($row['source']);
        $this->assertSame([], $this->logged);
    }

    /** @return iterable<string,array{0:string}> */
    public static function invalidSources(): iterable
    {
        yield 'faltan partes' => ['utm;google;cpc'];
        yield 'sobran partes' => ['utm;google;cpc;a;b'];
        yield 'más de 100 caracteres' => ['utm;' . str_repeat('a', 101) . ';;'];
        yield 'un correo' => ['utm;ana%40example.com;;'];
        yield 'UTF-8 inválido' => ['utm;%FF%FE;;'];
        yield 'caracteres de control' => ['utm;a%00b;;'];
        yield 'vacía' => [''];
    }

    public function testAHundredCharactersAreAccepted(): void
    {
        $this->add(5, headers: ['X-HWE-Cart-Source' => 'utm;' . str_repeat('%C3%B1', 100) . ';;']);
        $this->assertSame(str_repeat('ñ', 100), $this->row()['source']);
    }

    // ── Robustez ──────────────────────────────────────────────────────────

    public function testADatabaseFailureDoesNotReachTheCart(): void
    {
        $this->db->down = true;
        $this->add(5);
        $this->checkout($this->order(70));

        $this->assertSame([], $this->db->carts);
        $this->assertCount(2, $this->logged);
        $this->assertStringContainsString('server has gone away', $this->logged[0]);
        $this->assertSame(true, $this->db->suppressed[0], 'El aviso de SQL no puede salir en la respuesta.');
        $this->assertSame(false, end($this->db->suppressed), 'Y se deja como estaba.');
    }

    public function testTheResponsePassesThroughUntouched(): void
    {
        $response = (object) ['a' => 1];
        $request = new \WP_REST_Request([], ['X-HWE-Cart-Event' => 'checkout'], '/wc/store/v1/cart');
        $this->assertSame($response, Recorder::onRequestStart($response, null, $request));
        $this->assertSame($response, Recorder::onRequestEnd($response, null, $request));
        $this->assertNull(Recorder::onRequestStart(null));
    }
}
