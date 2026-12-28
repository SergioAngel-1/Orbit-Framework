<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;

/**
 * Tienda mínima para el módulo `abandoned-carts`: reloj, sesión, carrito y pedidos simulados, y
 * peticiones que recorren los mismos hooks, y en el mismo orden, que la Store API de WooCommerce.
 */
abstract class AbandonedCartsTestCase extends TestCase
{
    protected const HOUR = 3600;
    protected const DAY = 86400;
    protected const START = 1_800_000_000;

    protected int $now = self::START;
    protected string $session = 't_invitado';
    /** Tienda de la petición (`X-HWE-Scope`); '' = la principal. */
    protected string $scope = '';
    /** ¿Confirma el BFF que esa tienda puede medir? */
    protected bool $measured = true;
    protected bool $staff = false;
    protected bool $loggedIn = false;
    /** @var array<string,array<string,mixed>> */
    protected array $cart = [];
    /** @var list<string> */
    protected array $coupons = [];
    /** @var array<int,TestOrder> */
    protected array $orders = [];
    /** @var array<string,mixed> */
    protected array $config = [];
    /** @var array<string,mixed> */
    protected array $options = [];
    /** @var list<string> */
    protected array $logged = [];
    protected FakeCartsWpdb $db;

    protected function setUp(): void
    {
        parent::setUp();
        require_once dirname(__DIR__, 2) . '/Stubs/wp-rest.php';
        require_once dirname(__DIR__, 2) . '/Stubs/wc-order.php';
        require_once __DIR__ . '/TestOrder.php';

        $this->db = $GLOBALS['wpdb'] = new FakeCartsWpdb();

        Functions\when('time')->alias(fn (): int => $this->now);
        Functions\when('error_log')->alias(function (string $message): bool {
            $this->logged[] = $message;
            return true;
        });
        Functions\when('get_option')->alias(
            fn (string $name, mixed $default = false) => 'hwe_config' === $name ? $this->config : ($this->options[$name] ?? $default)
        );
        Functions\when('update_option')->alias(function (string $name, mixed $value): bool {
            $this->options[$name] = $value;
            return true;
        });
        Functions\when('hwe_request_scope')->alias(fn (): string => $this->scope);
        Functions\when('hwe_scope_of_order')->alias(static fn (\WC_Order $order): string => (string) $order->get_meta('_hwe_scope'));
        Functions\when('get_current_user_id')->alias(fn (): int => $this->loggedIn ? 7 : 0);
        Functions\when('wp_salt')->justReturn('sal-de-prueba');
        Functions\when('is_wp_error')->alias(static fn (mixed $value): bool => $value instanceof \WP_Error);
        Functions\when('is_user_logged_in')->alias(fn (): bool => $this->loggedIn);
        Functions\when('current_user_can')->alias(
            fn (string $capability): bool => 'manage_woocommerce' === $capability && $this->staff
        );
        Functions\when('get_woocommerce_currency')->justReturn('COP');
        Functions\when('wc_get_is_paid_statuses')->justReturn(['processing', 'completed']);
        Functions\when('wc_get_orders')->alias(fn (array $args): array => $this->findOrders($args));
        $test = $this;
        Functions\when('WC')->alias(static fn (): object => (object) [
            'session' => new class ($test) {
                public function __construct(private AbandonedCartsTestCase $test)
                {
                }

                public function get_customer_id(): string
                {
                    return $this->test->sessionId();
                }
            },
            'cart' => new class ($test) {
                public function __construct(private AbandonedCartsTestCase $test)
                {
                }

                public function get_cart(): array
                {
                    return $this->test->cartLines();
                }

                public function get_applied_coupons(): array
                {
                    return $this->test->appliedCoupons();
                }
            },
        ]);

        $this->loadOwnFile('plugins/hwe-abandoned-carts/hwe-abandoned-carts.php');
        \HWE_Abandoned_Carts_Recorder::register();
        \HWE_Abandoned_Carts_Orders::register();
    }

    public function sessionId(): string
    {
        return $this->session;
    }

    public function cartLines(): array
    {
        return $this->cart;
    }

    public function appliedCoupons(): array
    {
        return $this->coupons;
    }

    // ── Peticiones ────────────────────────────────────────────────────────

    /** Una petición a la Store API: arranque, trabajo, respuesta y `shutdown`. */
    protected function request(string $method, string $path, ?callable $work = null, array $headers = [], mixed $response = null): void
    {
        if ('' !== $this->scope && $this->measured) {
            $headers['X-HWE-Cart-Measured'] = '1';
        }
        $request = new \WP_REST_Request([], $headers, '/wc/store/v1/' . $path);
        $request->set_method($method);
        \HWE_Abandoned_Carts_Recorder::onRequestStart(null, null, $request);
        if (null !== $work) {
            $work();
        }
        \HWE_Abandoned_Carts_Recorder::onRequestEnd($response, null, $request);
        \HWE_Abandoned_Carts_Recorder::flush();
    }

    protected function add(int $product, int $quantity = 1, float $total = 10.0, float $tax = 0.0, array $headers = [], int $variation = 0): void
    {
        $this->request('POST', 'cart/add-item', function () use ($product, $quantity, $total, $tax, $variation): void {
            $this->cart["l$product-$variation"] = [
                'product_id' => $product, 'variation_id' => $variation, 'quantity' => $quantity,
                'line_total' => $total, 'line_tax' => $tax,
            ];
            \HWE_Abandoned_Carts_Recorder::markChanged();
        }, $headers);
    }

    protected function removeAll(): void
    {
        $this->request('POST', 'cart/remove-item', function (): void {
            $this->cart = [];
            \HWE_Abandoned_Carts_Recorder::markChanged();
        });
    }

    protected function event(string $event, array $headers = []): void
    {
        $this->request('GET', 'cart', null, ['X-HWE-Cart-Event' => $event] + $headers);
    }

    /**
     * `POST /checkout` como lo hace WooCommerce: el hook con el carrito lleno, el medio de pago
     * (que puede cambiar el estado) y, si no falla, el vaciado del carrito.
     */
    protected function checkout(TestOrder $order, ?string $statusFromGateway = null, bool $paymentFails = false): void
    {
        $this->orders[$order->id] = $order;
        $this->request('POST', 'checkout', function () use ($order, $statusFromGateway, $paymentFails): void {
            \HWE_Abandoned_Carts_Orders::onOrderPlaced($order);
            if (null !== $statusFromGateway) {
                $this->moveTo($order, $statusFromGateway);
            }
            if (!$paymentFails) {
                \HWE_Abandoned_Carts_Recorder::markEmptied();
                $this->cart = [];
            }
        });
    }

    /** Cambio de estado del pedido, como `WC_Order::status_transition()`. */
    protected function moveTo(TestOrder $order, string $status): void
    {
        $from = $order->status;
        $order->status = $status;
        \HWE_Abandoned_Carts_Orders::onStatusChanged($order->id, $from, $status, $order);
    }

    protected function order(int $id, string $email = 'ana@example.com', ?int $createdAt = null, int $customer = 0): TestOrder
    {
        $order = new TestOrder();
        $order->id = $id;
        $order->email = $email;
        $order->customer_id = $customer;
        $order->createdAt = $createdAt ?? $this->now;
        return $this->orders[$id] = $order;
    }

    // ── Lecturas ──────────────────────────────────────────────────────────

    /** La única fila del registro. */
    protected function row(): array
    {
        $this->assertCount(1, $this->db->carts, 'Se esperaba una sola fila.');
        return reset($this->db->carts);
    }

    protected function outcome(array $row): string
    {
        return \HWE_Abandoned_Carts_Outcome::of($row, $this->now, self::DAY);
    }

    protected function at(int $timestamp): string
    {
        return gmdate('Y-m-d H:i:s', $timestamp);
    }

    /** @return list<int|TestOrder> */
    private function findOrders(array $args): array
    {
        $found = array_filter($this->orders, static function (TestOrder $order) use ($args): bool {
            if (isset($args['billing_email']) && $order->email !== $args['billing_email']) {
                return false;
            }
            if (isset($args['date_created'])) {
                self::assertStringStartsWith('>=', $args['date_created']);
                if ($order->createdAt < (int) substr($args['date_created'], 2)) {
                    return false;
                }
            }
            return !isset($args['customer'])
                || in_array($order->email, $args['customer'], true)
                || in_array($order->customer_id, $args['customer'], true);
        });
        $limit = $args['limit'] ?? 10;
        if ($limit > 0) {
            $found = array_slice($found, (($args['page'] ?? 1) - 1) * $limit, $limit, true);
        }
        return 'ids' === ($args['return'] ?? '') ? array_keys($found) : array_values($found);
    }
}
