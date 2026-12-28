<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use Brain\Monkey\Filters;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/** El resultado de una fila: una prueba por rama y por borde del umbral. */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class OutcomeTest extends TestCase
{
    private const NOW = 1_800_000_000;
    private const THRESHOLD = 86400;

    #[DataProvider('cases')]
    public function testOutcome(string $expected, array $row): void
    {
        $this->loadOwnFile('plugins/hwe-abandoned-carts/includes/Outcome.php');
        $row += [
            'excluded' => null, 'purchased_at' => null, 'max_gap' => '0', 'order_status' => null,
            'last_activity_at' => gmdate('Y-m-d H:i:s', self::NOW),
        ];
        $this->assertSame($expected, \HWE_Abandoned_Carts_Outcome::of($row, self::NOW, self::THRESHOLD));
    }

    /** Las mismas filas por la expresión de SQL. `MetricsDatabaseTest` lo repite en una base real. */
    #[DataProvider('cases')]
    public function testTheSqlSaysTheSame(string $expected, array $row): void
    {
        $this->loadOwnFile('plugins/hwe-abandoned-carts/includes/Outcome.php');
        $GLOBALS['wpdb'] = new FakeCartsWpdb();
        $row += [
            'excluded' => null, 'purchased_at' => null, 'max_gap' => '0', 'order_status' => null,
            'last_activity_at' => gmdate('Y-m-d H:i:s', self::NOW),
        ];
        $this->assertSame($expected, $this->evaluate(\HWE_Abandoned_Carts_Outcome::sql(self::NOW, self::THRESHOLD), $row));
    }

    /** Un estado de la instancia vale igual en las dos; lo que no es un estado no llega al SQL. */
    public function testTheInstanceAddsAwaitingStatusesButCannotRemoveOnHold(): void
    {
        Filters\expectApplied('hwe_abandoned_carts_awaiting_statuses')->andReturn(['wc-por-confirmar', "x') OR (1=1", 7, null]);
        $this->loadOwnFile('plugins/hwe-abandoned-carts/includes/Outcome.php');
        $GLOBALS['wpdb'] = new FakeCartsWpdb();

        $this->assertSame(['on-hold', 'por-confirmar'], \HWE_Abandoned_Carts_Outcome::awaitingStatuses());
        $sql = \HWE_Abandoned_Carts_Outcome::sql(self::NOW, self::THRESHOLD);
        foreach (['on-hold' => 'awaiting_payment', 'por-confirmar' => 'awaiting_payment', 'pending' => 'abandoned'] as $status => $expected) {
            $row = [
                'excluded' => null, 'purchased_at' => null, 'max_gap' => '0', 'order_status' => $status,
                'last_activity_at' => gmdate('Y-m-d H:i:s', self::NOW - self::THRESHOLD),
            ];
            $this->assertSame($expected, \HWE_Abandoned_Carts_Outcome::of($row, self::NOW, self::THRESHOLD));
            $this->assertSame($expected, $this->evaluate($sql, $row));
        }
    }

    /** Evalúa un `CASE WHEN a AND b THEN 'x' … ELSE 'y' END` sobre una fila. */
    private function evaluate(string $sql, array $row): string
    {
        $this->assertSame(1, preg_match("/^CASE (.+) ELSE '(\w+)' END$/", $sql, $case));
        preg_match_all("/WHEN (.+?) THEN '(\w+)'/", $case[1], $branches, PREG_SET_ORDER);
        foreach ($branches as [, $conditions, $result]) {
            foreach (explode(' AND ', $conditions) as $condition) {
                $this->assertSame(1, preg_match("/^(\w+) (IS NOT NULL|>=|<=|IN) ?\(?'?([^()]*?)'?\)?$/", $condition, $m), $condition);
                $this->assertArrayHasKey($m[1], $row);
                $value = $row[$m[1]];
                $holds = null !== $value && match ($m[2]) {
                    'IS NOT NULL' => true,
                    'IN' => in_array($value, explode("','", $m[3]), true),
                    '>=' => $value >= $m[3],
                    '<=' => $value <= $m[3],
                };
                if (!$holds) {
                    continue 2;
                }
            }
            return $result;
        }
        return $case[2];
    }

    /** @return iterable<string,array{0:string,1:array<string,mixed>}> */
    public static function cases(): iterable
    {
        $idle = static fn (int $seconds): array => ['last_activity_at' => gmdate('Y-m-d H:i:s', self::NOW - $seconds)];
        $paid = ['purchased_at' => '2027-01-01 00:00:00'];

        yield 'recién usado' => ['active', []];
        yield 'un segundo antes del umbral' => ['active', $idle(self::THRESHOLD - 1)];
        yield 'justo en el umbral' => ['abandoned', $idle(self::THRESHOLD)];
        yield 'comprado sin pausa larga' => ['purchased', $paid + ['max_gap' => (string) (self::THRESHOLD - 1)]];
        yield 'comprado tras una pausa del umbral' => ['recovered', $paid + ['max_gap' => (string) self::THRESHOLD]];
        yield 'en espera de pago, aunque lleve días' => ['awaiting_payment', ['order_status' => 'on-hold'] + $idle(9 * self::THRESHOLD)];
        yield 'pedido pendiente de pago abandonado' => ['abandoned', ['order_status' => 'pending'] + $idle(self::THRESHOLD)];
        yield 'la compra manda sobre el estado del pedido' => ['purchased', $paid + ['order_status' => 'on-hold']];
        yield 'la exclusión manda sobre todo' => ['excluded', $paid + ['excluded' => 'login', 'order_status' => 'on-hold']];
    }
}
