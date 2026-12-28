<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use Brain\Monkey\Filters;
use HWE_Abandoned_Carts_Orders as Orders;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/** Del carrito al pedido, a la compra y al duplicado en otro dispositivo. */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class OrdersTest extends AbandonedCartsTestCase
{
    public function testTheOrderIsLinkedAndTheRowStaysOpen(): void
    {
        $this->add(5, 2, 40.0);
        $this->now += self::HOUR;
        $this->checkout($order = $this->order(70));

        $row = $this->row();
        $this->assertSame((string) $row['id'], $order->get_meta('_hwe_cart_id'));
        $this->assertSame(1, $order->saved);
        $this->assertSame(70, $row['order_id']);
        $this->assertSame('pending', $row['order_status']);
        $this->assertSame($this->at($this->now), $row['order_at']);
        $this->assertSame($this->at($this->now), $row['checkout_at'], 'Crear el pedido implica haber llegado al checkout.');
        $this->assertSame($this->at($this->now), $row['last_activity_at']);
        $this->assertNotNull($row['open_key']);
    }

    public function testWooCommerceEmptyingTheCartIsNotTheCustomerEmptyingIt(): void
    {
        $this->add(5, 2, 40.0);
        $this->checkout($this->order(70));
        $this->assertSame([], $this->cart);

        $row = $this->row();
        $this->assertNull($row['emptied_at']);
        $this->assertSame('40.0000', $row['value']);
        $this->assertCount(1, $this->db->items);
    }

    public function testAnOrderWithoutAPreviousRowOpensOne(): void
    {
        $this->cart = ['a' => ['product_id' => 5, 'quantity' => 1, 'line_total' => 9.0]];
        $this->checkout($this->order(70));
        $this->assertSame(70, $this->row()['order_id']);
    }

    public function testAStatusChangeInTheSameRequestIsSeen(): void
    {
        $this->add(5);
        $this->checkout($this->order(70), 'processing');
        $row = $this->row();
        $this->assertSame('purchased', $this->outcome($row));
        $this->assertNull($row['open_key']);
        $this->assertSame('processing', $row['order_status']);
    }

    public function testAnOrderAlreadyPaidInTheSameHookIsAPurchase(): void
    {
        $this->add(5);
        $order = $this->order(70);
        $order->status = 'processing';
        $this->checkout($order);
        $this->assertNotNull($this->row()['purchased_at']);
    }

    public function testAnOrderOnHoldIsAwaitingPayment(): void
    {
        $this->add(5);
        $this->checkout($this->order(70), 'on-hold');
        $this->now += 5 * self::DAY;
        $this->assertSame('awaiting_payment', $this->outcome($this->row()));
    }

    public function testAnOrderOnHoldClosesTheRowAndTheNextCartIsAnother(): void
    {
        $this->add(5, 1, 40.0);
        $this->checkout($order = $this->order(70), 'on-hold');
        $this->assertNull($this->row()['open_key']);
        $this->assertNull($this->row()['purchased_at']);
        $this->assertNull($this->row()['excluded']);

        $this->now += self::HOUR;
        $this->add(6, 1, 9.0);
        $this->assertCount(2, $this->db->carts);
        $this->assertSame('40.0000', $this->db->carts[1]['value'], 'El carrito nuevo no pisa el del pedido.');

        // El cobro a mano marca SU fila; la nueva sigue abierta.
        $this->moveTo($order, 'processing');
        $this->assertSame('purchased', $this->outcome($this->db->carts[1]));
        $this->assertSame('active', $this->outcome($this->db->carts[2]));
        $this->assertNotNull($this->db->carts[2]['open_key']);
    }

    public function testAPendingFailedOrCancelledOrderKeepsTheRowOpen(): void
    {
        $this->add(5);
        $this->checkout($order = $this->order(70), paymentFails: true);
        foreach (['failed', 'pending', 'cancelled'] as $status) {
            $this->moveTo($order, $status);
            $this->assertNotNull($this->row()['open_key'], $status);
        }
    }

    public function testAnOlderOrderOnHoldDoesNotCloseTheRow(): void
    {
        $this->add(5);
        $this->checkout($first = $this->order(70), 'failed', paymentFails: true);
        $this->checkout($this->order(71), paymentFails: true);
        $this->moveTo($first, 'on-hold');
        $this->assertNotNull($this->row()['open_key']);
    }

    public function testAFailedPaymentAndItsRetryAreOneAttempt(): void
    {
        $this->add(5);
        $first = $this->order(70);
        $this->checkout($first, 'failed', paymentFails: true);
        $this->now += self::HOUR;
        $second = $this->order(71);
        $this->checkout($second);
        $this->assertSame(71, $this->row()['order_id']);
        $this->assertSame($this->at($this->now), $this->row()['order_at']);

        // El estado del pedido anterior ya no describe el intento.
        $this->moveTo($first, 'cancelled');
        $this->assertSame('pending', $this->row()['order_status']);

        $this->moveTo($second, 'processing');
        $this->assertSame('purchased', $this->outcome($this->row()));
    }

    public function testRetryingTheSameOrderKeepsItsDate(): void
    {
        $this->add(5);
        $order = $this->order(70);
        $this->checkout($order, 'failed', paymentFails: true);
        $placed = $this->at($this->now);
        $this->now += self::HOUR;
        $order->status = 'pending';
        $this->checkout($order);
        $this->assertSame($placed, $this->row()['order_at']);
        $this->assertSame('pending', $this->row()['order_status']);
    }

    public function testPayingClosesTheRowAndTheNextCartIsAnother(): void
    {
        $this->add(5);
        $this->checkout($order = $this->order(70));
        $this->now += self::HOUR;
        $this->moveTo($order, 'processing');
        $this->add(6);

        $this->assertCount(2, $this->db->carts);
        $this->assertSame($this->at($this->now), $this->db->carts[1]['purchased_at']);
        $this->assertSame(0, $this->db->carts[1]['max_gap'], 'Que el banco confirme no es actividad del cliente.');
        $this->assertSame('active', $this->outcome($this->db->carts[2]));
    }

    public function testARepeatedWebhookChangesNothing(): void
    {
        $this->add(5);
        $this->checkout($order = $this->order(70));
        $this->moveTo($order, 'processing');
        $row = $this->row();

        $this->now += self::DAY;
        $this->moveTo($order, 'processing');
        $this->assertSame($row, $this->row());
    }

    public function testCancellingOrRefundingDoesNotUndoThePurchase(): void
    {
        $this->add(5);
        $this->checkout($order = $this->order(70));
        $this->moveTo($order, 'completed');
        $this->moveTo($order, 'refunded');
        $row = $this->row();
        $this->assertSame('purchased', $this->outcome($row));
        $this->assertSame('refunded', $row['order_status']);
    }

    public function testAnOrderWithoutItsRowIsIgnored(): void
    {
        $this->add(5);
        $writes = $this->db->writes;
        $this->moveTo($this->order(99), 'processing');
        Orders::onStatusChanged(99, 'pending', 'processing');
        $this->assertSame($writes, $this->db->writes);
        $this->assertSame([], $this->logged);
    }

    public function testStatusChangesByStaffCount(): void
    {
        $this->add(5);
        $this->checkout($order = $this->order(70), 'on-hold');
        $this->staff = true;
        $this->moveTo($order, 'processing');
        $this->assertNotNull($this->row()['purchased_at']);
    }

    public function testBuyingOnAnotherDeviceExcludesTheUnpaidAttempt(): void
    {
        $this->attemptOnAnotherDevice('ana@example.com', self::START);
        $this->now = self::START + 7 * self::DAY;
        $this->buy();

        $this->assertSame('duplicate', $this->db->carts[1]['excluded']);
        $this->assertNull($this->db->carts[1]['open_key'], 'Su siguiente carrito es otro intento.');
        $this->assertNull($this->db->carts[2]['excluded']);
    }

    public function testAnOlderAttemptOrAnotherBuyerIsNotADuplicate(): void
    {
        $this->attemptOnAnotherDevice('ana@example.com', self::START);
        $this->attemptOnAnotherDevice('luis@example.com', self::START + 7 * self::DAY, 61);
        $this->now = self::START + 7 * self::DAY + 1;
        $this->buy();

        $this->assertNull($this->db->carts[1]['excluded']);
        $this->assertNull($this->db->carts[2]['excluded']);
    }

    public function testAPaidAttemptIsNeverADuplicate(): void
    {
        $this->attemptOnAnotherDevice('ana@example.com', self::START);
        $this->moveTo($this->orders[60], 'processing');
        $this->buy();
        $this->assertNull($this->db->carts[1]['excluded']);
    }

    public function testAnOrderWithoutEmailExcludesNobody(): void
    {
        $this->attemptOnAnotherDevice('', self::START);
        $this->buy('');
        $this->assertNull($this->db->carts[1]['excluded']);
    }

    /** Dos tiendas son dos compras distintas, aunque el correo sea el mismo. */
    public function testBuyingInAnotherStoreIsNotADuplicate(): void
    {
        $this->scope = 'norte';
        $this->attemptOnAnotherDevice('ana@example.com', self::START, 60);
        $this->scope = '';
        $this->attemptOnAnotherDevice('ana@example.com', self::START, 61);
        $this->buy();

        $this->assertSame('norte', $this->db->carts[1]['scope']);
        $this->assertNull($this->db->carts[1]['excluded']);
        $this->assertSame('duplicate', $this->db->carts[2]['excluded']);
    }

    /** El webhook de pago llega sin tienda: manda la del pedido. */
    public function testThePaymentWebhookUsesTheStoreOfTheOrder(): void
    {
        $this->scope = 'norte';
        $this->attemptOnAnotherDevice('ana@example.com', self::START, 60);
        $this->add(5);
        $order = $this->order(70);
        $order->update_meta_data('_hwe_scope', 'norte');
        $this->checkout($order);
        $this->scope = '';
        $this->moveTo($order, 'processing');

        $this->assertSame('duplicate', $this->db->carts[1]['excluded']);
    }

    public function testAnInstanceStatusCanAlsoBeAwaitingPayment(): void
    {
        Filters\expectApplied('hwe_abandoned_carts_awaiting_statuses')->andReturnUsing(
            static fn (array $statuses): array => [...$statuses, 'wc-por-confirmar']
        );
        $this->add(5);
        $this->checkout($this->order(70), 'por-confirmar');
        $this->now += 5 * self::DAY;

        $this->assertNull($this->row()['open_key']);
        $this->assertSame('awaiting_payment', $this->outcome($this->row()));
    }

    public function testAnExcludedAttemptThatIsPaidIsAPurchase(): void
    {
        $this->add(5);
        $this->checkout($order = $this->order(70));
        // Volvió a llenar el carrito antes de iniciar sesión: ese sí se descarta.
        $this->add(5);
        $this->event('discarded');
        $this->assertSame('login', $this->row()['excluded']);
        $this->moveTo($order, 'processing');
        $this->assertSame('purchased', $this->outcome($this->row()));
    }

    public function testTheHookRunsAfterTheModulesThatCanRejectTheOrder(): void
    {
        $this->assertGreaterThan(100, has_action('woocommerce_store_api_checkout_order_processed', [Orders::class, 'onOrderPlaced']));
        $this->assertNotFalse(has_action('woocommerce_order_status_changed', [Orders::class, 'onStatusChanged']));
    }

    private function attemptOnAnotherDevice(string $email, int $at, int $orderId = 60): void
    {
        $this->now = $at;
        $this->session = "t_otro$orderId";
        $this->add(5);
        $this->checkout($this->order($orderId, $email));
        $this->session = 't_invitado';
    }

    private function buy(string $email = 'ana@example.com'): void
    {
        $this->add(5);
        $this->checkout($this->order(70, $email), 'processing');
    }
}
