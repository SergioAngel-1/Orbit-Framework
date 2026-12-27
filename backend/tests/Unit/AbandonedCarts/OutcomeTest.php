<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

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
