<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use HWE_Abandoned_Carts_Metrics as Metrics;
use HWE_Abandoned_Carts_Outcome as Outcome;
use HWE_Abandoned_Carts_Schema as Schema;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Las consultas de `Metrics` contra MariaDB/MySQL de verdad, comparadas con el mismo cálculo hecho
 * fila a fila en PHP con `Outcome::of()`. Solo corre con `HWE_TEST_MYSQL_SOCKET` (socket de una
 * instancia DESECHABLE con root sin contraseña); sin él se salta.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class MetricsDatabaseTest extends TestCase
{
    private const NOW = 1_800_000_000; // Viernes 15 de enero de 2027, 03:00 en Bogotá.
    private const DAY = 86400;

    private MysqlWpdb $db;
    /** @var list<array<string,mixed>> */
    private array $rows = [];
    /** @var list<array<string,mixed>> */
    private array $items = [];

    protected function setUp(): void
    {
        parent::setUp();
        $socket = (string) getenv('HWE_TEST_MYSQL_SOCKET');
        if ('' === $socket) {
            $this->markTestSkipped('Sin HWE_TEST_MYSQL_SOCKET: no hay base de datos de pruebas.');
        }
        foreach (['Outcome', 'Schema', 'Metrics'] as $file) {
            $this->loadOwnFile("plugins/hwe-abandoned-carts/includes/$file.php");
        }
        $this->db = $GLOBALS['wpdb'] = new MysqlWpdb($socket);
        $this->db->run('DROP TABLE IF EXISTS wp_hwe_carts, wp_hwe_cart_items, wp_posts');
        foreach (array_filter(array_map('trim', explode(';', Schema::sql()))) as $sql) {
            $this->db->run($sql);
        }
        $this->db->run('CREATE TABLE wp_posts (ID bigint unsigned PRIMARY KEY, post_title text NOT NULL)');
        $this->fill();
    }

    /** 1.200 carritos deterministas que cruzan los bordes de periodo, semana y umbral. */
    private function fill(): void
    {
        mt_srand(7);
        $pick = static fn (array $values): mixed => $values[mt_rand(0, count($values) - 1)];
        $date = static fn (int $at): string => gmdate('Y-m-d H:i:s', $at);
        for ($id = 1; $id <= 1200; $id++) {
            // Un tercio, pegado a una medianoche de Bogotá (05:00 UTC).
            $created = 0 === $id % 3
                ? self::NOW - self::NOW % self::DAY + 5 * 3600 - mt_rand(0, 185) * self::DAY + mt_rand(-1, 1)
                : self::NOW - mt_rand(0, 185 * self::DAY);
            $created = min($created, self::NOW);
            $last    = min(self::NOW, $created + $pick([0, 600, 5 * 3600, 3 * self::DAY]));
            if (0 === $id % 10) {
                $last = self::NOW - self::DAY + mt_rand(-1, 1);
                $created = 0 === $id % 20 ? $last : min($created, $last);
            }
            $checkout = mt_rand(0, 2) > 0;
            $order    = $checkout && mt_rand(0, 1) > 0;
            $paid     = $order && mt_rand(0, 2) > 0;
            $source   = $pick([[null, null, null], ['utm', 'google', 'cpc'], ['organic', 'google', null], ['typein', '(direct)', null], [null, 'boletín', null]]);
            $row      = [
                'id' => $id, 'cart_key' => "k$id", 'open_key' => null, 'created_at' => $date($created), 'last_activity_at' => $date($last),
                'max_gap' => $pick([0, 3600, self::DAY - 1, self::DAY, 5 * self::DAY]),
                'checkout_at' => $checkout ? $date($last) : null,
                'order_at' => $order ? $date($created + $pick([5, 3599, 3600, 50000, self::DAY, self::DAY + 1, 9 * self::DAY])) : null,
                'order_id' => $order ? $id : null,
                'order_status' => $paid ? 'processing' : ($order ? $pick(['pending', 'failed', 'on-hold']) : null),
                'purchased_at' => $paid ? $date($last) : null,
                'emptied_at' => mt_rand(0, 4) ? null : $date($last),
                'excluded' => mt_rand(0, 9) ? null : $pick(['login', 'duplicate']),
                'is_customer' => mt_rand(0, 1), 'device' => $pick([null, 'mobile', 'desktop']),
                'source_type' => $source[0], 'source' => $source[1], 'medium' => $source[2], 'campaign' => null,
                'has_coupon' => mt_rand(0, 1), 'items_count' => 1, 'value' => mt_rand(100, 99999) / 4,
                'currency' => $pick(['COP', 'COP', 'USD']), 'scope' => $pick(['', '', 'norte', 'sur']),
            ];
            $this->db->insert('wp_hwe_carts', $row);
            $this->rows[] = $row;
            foreach (array_unique([mt_rand(1, 14), mt_rand(1, 14)]) as $product) {
                foreach (0 === $product % 5 ? [1, 2] : [0] as $variation) {
                    $item = ['cart_id' => $id, 'product_id' => $product, 'variation_id' => $variation, 'quantity' => mt_rand(1, 4), 'total' => mt_rand(100, 9999) / 4];
                    $this->db->insert('wp_hwe_cart_items', $item);
                    $this->items[] = $item;
                }
            }
        }
        for ($product = 1; $product <= 12; $product++) {
            $this->db->insert('wp_posts', ['ID' => $product, 'post_title' => "Producto de prueba $product"]);
        }
    }

    public function testEveryRowIsClassifiedLikeThePureFunction(): void
    {
        $sql = Outcome::sql(self::NOW, self::DAY);
        $all = array_column($this->db->get_results("SELECT id, $sql AS outcome FROM wp_hwe_carts", 'ARRAY_A'), 'outcome', 'id');
        $this->assertSame('', $this->db->last_error);
        $seen = [];
        foreach ($this->rows as $row) {
            $expected = Outcome::of($row, self::NOW, self::DAY);
            $this->assertSame($expected, $all[$row['id']], json_encode($row));
            $seen[$expected] = true;
        }
        $this->assertCount(6, $seen, 'Los datos tienen que pasar por los seis resultados.');
    }

    /** Tiendas por host: cada tienda, y también la principal, solo con sus carritos. */
    #[DataProvider('stores')]
    public function testAStoreCountsOnlyItsCarts(string $scope): void
    {
        $this->assertSame(['', 'norte', 'sur'], Metrics::scopes());
        $this->rows  = array_values(array_filter($this->rows, static fn (array $row): bool => $row['scope'] === $scope));
        $this->assertGreaterThan(100, count($this->rows));
        $this->assertFigures(90, $scope);
        foreach ((new Metrics(7, self::NOW, self::DAY, new \DateTimeZone('America/Bogota'), 1, 1, $scope))->weeks() as $week) {
            $this->assertSame($this->tally($this->settled($this->between($week['from'], $week['to']))), $week['tally']);
        }
    }

    /** @return iterable<string,array{0:string}> */
    public static function stores(): iterable
    {
        yield 'principal' => [''];
        yield 'norte' => ['norte'];
    }

    public function testTheTablesHaveTheStoreColumnAndItsIndex(): void
    {
        $columns = array_column($this->db->get_results('SHOW COLUMNS FROM wp_hwe_carts', 'ARRAY_A'), 'Default', 'Field');
        $this->assertSame('', $columns['scope']);
        $this->assertContains('scope_created_at', array_column($this->db->get_results('SHOW INDEX FROM wp_hwe_carts', 'ARRAY_A'), 'Key_name'));
    }

    #[DataProvider('periods')]
    public function testTheFiguresAreThoseOfCountingRowByRow(int $days): void
    {
        $this->assertFigures($days, null);
    }

    private function assertFigures(int $days, ?string $scope): void
    {
        $metrics = new Metrics($days, self::NOW, self::DAY, new \DateTimeZone('America/Bogota'), 1, 1, $scope);
        // Medianoche de Bogotá del 15-ene-2027 = 05:00 UTC; el periodo incluye hoy.
        $from    = gmmktime(5, 0, 0, 1, 15 - ($days - 1), 2027);
        $this->assertSame($from, $metrics->from());
        $current  = $this->between($from, PHP_INT_MAX);
        $all      = $current;
        $current  = $this->settled($current);
        $rated    = $this->outcomes($current, Outcome::RATED);
        $lost     = $this->outcomes($current, [Outcome::ABANDONED]);
        $before   = $this->settled($this->between($from - $days * self::DAY, $from));
        $summary  = $metrics->summary();

        $this->assertSame(count($all), $summary['carts']);
        $this->assertSame(count($all) - count($current), $summary['outside']['recent']);
        $this->assertGreaterThan(0, $summary['outside']['recent']);
        $this->assertSame($this->tally($current), $summary['tally']);
        $this->assertSame($this->tally($before), $summary['previous']);
        $this->assertSame(count($this->outcomes($current, [Outcome::RECOVERED])), $summary['recovered']);
        $this->assertSame(count(array_filter(array_column($lost, 'emptied_at'))), $summary['emptied']);
        $this->assertEqualsWithDelta($this->sumBy($lost, 'currency', 'value'), $summary['value'], 0.001);
        $this->assertSame(count($rated), array_sum($summary['funnel']), 'El embudo reparte el total de la tasa.');
        $this->assertSame($summary['tally']['abandoned'], array_sum($summary['funnel']) - $summary['funnel']['paid']);
        $this->assertSame(count(array_filter($lost, static fn ($r) => null === $r['checkout_at'] && null === $r['order_at'])), $summary['funnel']['no_checkout']);
        $this->assertSame(count(array_filter($lost, static fn ($r) => null !== $r['order_at'])), $summary['funnel']['unpaid']);
        $this->assertSame(count($all), count($rated) + array_sum($summary['outside']));
        $this->assertSame(
            count(array_filter($current, static fn ($r) => 'login' === $r['excluded'])),
            $summary['outside']['login']
        );

        $segments = $metrics->segments();
        foreach (['device' => 'device', 'customer' => 'is_customer', 'coupon' => 'has_coupon'] as $segment => $column) {
            foreach ($segments[$segment] as $key => $tally) {
                $this->assertSame($this->tally(array_filter($current, static fn ($r) => (string) $r[$column] === (string) $key)), $tally, "$segment $key");
            }
            $this->assertSame(count($rated), array_sum(array_column($segments[$segment], 'total')), $segment);
        }

        $sources = $metrics->sources();
        $this->assertSame(count(array_filter($rated, static fn ($r) => null !== $r['source'])), $sources['covered']);
        foreach ($sources['rows'] as $source) {
            $same = array_filter($current, static fn ($r) => [(string) $r['source_type'], (string) $r['source'], (string) $r['medium']] === [$source['type'], $source['source'], $source['medium']]);
            $this->assertSame($this->tally($same), $source['tally']);
        }

        $this->assertProducts($metrics->products(), $lost);

        $elapsed = array_map(
            static fn ($r) => strtotime($r['order_at'] . ' UTC') - strtotime($r['created_at'] . ' UTC'),
            $this->outcomes($current, [Outcome::PURCHASED, Outcome::RECOVERED])
        );
        sort($elapsed);
        $n     = count($elapsed);
        $times = $metrics->orderTimes();
        $this->assertSame($n, $times['total']);
        $this->assertSame((int) round(($elapsed[intdiv($n - 1, 2)] + $elapsed[intdiv($n, 2)]) / 2), $times['median']);
        $this->assertSame(count(array_filter($elapsed, static fn ($s) => $s < 3600)), $times['under_hour']);
        $this->assertSame(count(array_filter($elapsed, static fn ($s) => $s > self::DAY)), $times['over_day']);
        $this->assertSame($n, $times['under_hour'] + $times['under_day'] + $times['over_day']);
    }

    /** @return iterable<string,array{0:int}> */
    public static function periods(): iterable
    {
        yield '7 días' => [7];
        yield '30 días' => [30];
        yield '90 días' => [90];
    }

    #[DataProvider('weekStarts')]
    public function testWeeksAreCutAtLocalMidnight(int $weekStart, int $currentFrom): void
    {
        $metrics = new Metrics(7, self::NOW, self::DAY, new \DateTimeZone('America/Bogota'), $weekStart, 1);
        $weeks   = $metrics->weeks();
        $this->assertCount(12, $weeks);
        $this->assertSame($currentFrom, end($weeks)['from']);
        foreach ($weeks as $week) {
            $this->assertSame(7 * self::DAY, $week['to'] - $week['from']);
            $this->assertSame($this->tally($this->settled($this->between($week['from'], $week['to']))), $week['tally']);
        }
    }

    /** @return iterable<string,array{0:int,1:int}> */
    public static function weekStarts(): iterable
    {
        yield 'lunes' => [1, gmmktime(5, 0, 0, 1, 11, 2027)];
        yield 'domingo' => [0, gmmktime(5, 0, 0, 1, 10, 2027)];
        yield 'sábado' => [6, gmmktime(5, 0, 0, 1, 9, 2027)];
    }

    /** Cada hora de cada día: dos carritos que se abandonan y uno que compra a los diez minutos. */
    public function testTheSameBehaviourEveryDayGivesTheSameRate(): void
    {
        $this->db->run('DELETE FROM wp_hwe_carts');
        for ($at = self::NOW - 600, $id = 1; $at > self::NOW - 15 * self::DAY; $at -= 3600) {
            foreach ([false, false, true] as $buys) {
                $end = gmdate('Y-m-d H:i:s', $at + ($buys ? 600 : 0));
                $this->db->insert('wp_hwe_carts', [
                    'id' => $id, 'cart_key' => 'k' . $id++, 'created_at' => gmdate('Y-m-d H:i:s', $at), 'last_activity_at' => $end,
                    'order_at' => $buys ? $end : null, 'purchased_at' => $buys ? $end : null, 'device' => 'mobile', 'currency' => 'COP',
                ]);
            }
        }
        $metrics = new Metrics(7, self::NOW, self::DAY, new \DateTimeZone('America/Bogota'), 1, 1);
        $summary = $metrics->summary();
        $this->assertSame($summary['previous']['rate'], $summary['tally']['rate']);
        $this->assertEqualsWithDelta(200 / 3, $summary['tally']['rate'], 0.0001);
        $this->assertSame(3 * 24, $summary['outside']['recent']);
        $this->assertSame(0, $summary['outside']['active']);
        $this->assertSame($summary['tally'], $metrics->segments()['device']['mobile']);
    }

    public function testWithoutCartsNothingDividesByZero(): void
    {
        $this->db->run('DELETE FROM wp_hwe_carts');
        $metrics = new Metrics(30, self::NOW, self::DAY, new \DateTimeZone('UTC'), 1, 1);
        $summary = $metrics->summary();
        $this->assertSame(0, $summary['carts']);
        $this->assertNull($summary['tally']['rate']);
        $this->assertSame([], $metrics->products());
        $this->assertSame(['covered' => 0, 'rows' => []], $metrics->sources());
        $this->assertSame(['total' => 0, 'median' => null, 'under_hour' => 0, 'under_day' => 0, 'over_day' => 0], $metrics->orderTimes());
    }

    private function assertProducts(array $products, array $lost): void
    {
        $lost     = array_flip(array_column($lost, 'id'));
        $currency = array_column($this->rows, 'currency', 'id');
        $expected = [];
        foreach ($this->items as $item) {
            if (isset($lost[$item['cart_id']])) {
                $p = &$expected[$item['product_id']];
                $p['carts'][$item['cart_id']] = true;
                $p['units'] = ($p['units'] ?? 0) + $item['quantity'];
                $code = $currency[$item['cart_id']];
                $p['value'][$code] = ($p['value'][$code] ?? 0) + $item['total'];
                unset($p);
            }
        }
        uksort($expected, static fn ($a, $b) => [count($expected[$b]['carts']), $expected[$b]['units'], $a] <=> [count($expected[$a]['carts']), $expected[$a]['units'], $b]);
        $expected = array_slice($expected, 0, Metrics::TOP, true);
        $this->assertSame(array_keys($expected), array_column($products, 'id'));
        foreach ($products as $product) {
            $row = $expected[$product['id']];
            $this->assertSame(count($row['carts']), $product['carts'], 'Dos variaciones en un carrito son un carrito.');
            $this->assertSame($row['units'], $product['units']);
            ksort($row['value']);
            ksort($product['value']);
            $this->assertEqualsWithDelta($row['value'], $product['value'], 0.001);
            $this->assertSame($product['id'] <= 12 ? "Producto de prueba {$product['id']}" : '', $product['name']);
        }
    }

    private function between(int $from, int $to): array
    {
        return array_filter($this->rows, static function (array $row) use ($from, $to): bool {
            $at = strtotime($row['created_at'] . ' UTC');
            return $at >= $from && $at < $to;
        });
    }

    /** Los que ya tienen edad para entrar en la tasa. */
    private function settled(array $rows): array
    {
        return array_filter($rows, static fn (array $row): bool => strtotime($row['created_at'] . ' UTC') <= self::NOW - self::DAY);
    }

    private function outcomes(array $rows, array $outcomes): array
    {
        return array_values(array_filter($rows, static fn ($row) => in_array(Outcome::of($row, self::NOW, self::DAY), $outcomes, true)));
    }

    private function tally(array $rows): array
    {
        return Metrics::tally(count($this->outcomes($rows, [Outcome::ABANDONED])), count($this->outcomes($rows, Outcome::RATED)));
    }

    private function sumBy(array $rows, string $key, string $column): array
    {
        $sums = [];
        foreach ($rows as $row) {
            $sums[$row[$key]] = ($sums[$row[$key]] ?? 0) + $row[$column];
        }
        arsort($sums);
        return $sums;
    }
}
