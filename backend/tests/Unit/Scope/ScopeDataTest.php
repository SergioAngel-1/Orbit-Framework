<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `mu-plugins/hwe-scope-data.php`: pedidos, carrito persistente y dirección por ámbito.
 * Sin cabeceras del BFF (sin tiendas por host), ninguna función cambia nada.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class ScopeDataTest extends TestCase
{
    private const SECRET = 'secreto-interno-de-prueba-0123456789';

    /** @var array<int,array<string,mixed>> */
    private array $userMeta = [];

    protected function setUp(): void
    {
        define('HWE_REVALIDATION_SECRET', self::SECRET);
        parent::setUp();
        $_SERVER = [];
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        Functions\when('get_user_meta')->alias(fn (int $id, string $key) => $this->userMeta[$id][$key] ?? '');
        Functions\when('update_user_meta')->alias(function (int $id, string $key, $value): bool {
            $this->userMeta[$id][$key] = $value;
            return true;
        });
        $this->loadOwnFile('mu-plugins/hwe-scope-data.php');
    }

    private function bff(string $scope = '', bool $isolated = false): void
    {
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::SECRET;
        if ('' !== $scope) {
            $_SERVER['HTTP_X_HWE_SCOPE'] = $scope;
        }
        if ($isolated) {
            $_SERVER['HTTP_X_HWE_SCOPE_ISOLATION'] = '1';
        }
    }

    private function order(string $scope = '', int $customer = 7): object
    {
        return new class ($scope, $customer) {
            /** @var array<string,mixed> */
            public array $meta = [];

            public function __construct(string $scope, private int $customer)
            {
                if ('' !== $scope) {
                    $this->meta['_hwe_scope'] = $scope;
                }
            }

            public function get_meta(string $key, bool $single = true)
            {
                return $this->meta[$key] ?? '';
            }

            public function update_meta_data(string $key, $value): void
            {
                $this->meta[$key] = $value;
            }

            public function get_customer_id(): int
            {
                return $this->customer;
            }

            /** @return array<string,string> */
            public function get_address(string $type): array
            {
                return ['first_name' => 'Ana', 'city' => 'shipping' === $type ? 'Envío' : 'Factura'];
            }
        };
    }

    private function request(string $method, string $route, array $params = []): object
    {
        return new class ($method, $route, $params) {
            public function __construct(private string $method, private string $route, public array $params)
            {
            }

            public function get_method(): string
            {
                return $this->method;
            }

            public function get_route(): string
            {
                return $this->route;
            }

            public function get_param(string $key)
            {
                return $this->params[$key] ?? null;
            }

            public function offsetUnset(string $key): void
            {
                unset($this->params[$key]);
            }
        };
    }

    public function testTheOrderIsStampedOnlyInAStore(): void
    {
        $main = $this->order();
        $this->bff();
        hwe_scope_stamp_order($main);
        $this->assertSame([], $main->meta);

        $store = $this->order();
        $this->bff('norte');
        hwe_scope_stamp_order($store);
        $this->assertSame('norte', $store->meta['_hwe_scope']);
    }

    public function testTheHeaderWithoutSecretDoesNotStamp(): void
    {
        $_SERVER['HTTP_X_HWE_SCOPE'] = 'norte';
        $order = $this->order();
        hwe_scope_stamp_order($order);
        $this->assertSame([], $order->meta);
    }

    public function testOrderListIsFilteredOnlyWithIsolation(): void
    {
        $this->bff('norte');
        $this->assertSame(['customer' => 7], hwe_scope_orders_query(['customer' => 7]), 'sin aislamiento, todo');

        $this->bff('norte', true);
        $args = hwe_scope_orders_query(['customer' => 7]);
        $this->assertSame([['key' => '_hwe_scope', 'value' => 'norte', 'compare' => '=']], $args['meta_query']);

        $_SERVER = [];
        $this->bff('', true);
        $args = hwe_scope_orders_query(['customer' => 7]);
        $this->assertSame([['key' => '_hwe_scope', 'compare' => 'NOT EXISTS']], $args['meta_query']);
    }

    public function testAnOrderFromAnotherScopeIsNotFound(): void
    {
        $orders = [5 => $this->order('norte'), 6 => $this->order()];
        Functions\when('wc_get_order')->alias(static fn (int $id) => $orders[$id] ?? false);

        $this->bff('', true);
        $error = hwe_scope_guard_single_order(null, null, $this->request('GET', '/wc/v3/orders/5'));
        $this->assertInstanceOf(\WP_Error::class, $error);
        $this->assertNull(hwe_scope_guard_single_order(null, null, $this->request('GET', '/wc/v3/orders/6')));

        $_SERVER = [];
        $this->bff('norte', true);
        $this->assertNull(hwe_scope_guard_single_order(null, null, $this->request('PUT', '/wc/v3/orders/5')));
        $this->assertInstanceOf(\WP_Error::class, hwe_scope_guard_single_order(null, null, $this->request('GET', '/wc/v3/orders/6/notes')));

        $_SERVER = [];
        $this->bff('norte');
        $this->assertNull(hwe_scope_guard_single_order(null, null, $this->request('GET', '/wc/v3/orders/6')), 'sin aislamiento (webhook), se ve');
    }

    public function testTheOrderGuardIgnoresTheCaseOfTheRoute(): void
    {
        // WordPress empareja las rutas REST sin distinguir mayúsculas.
        $orders = [5 => $this->order('norte')];
        Functions\when('wc_get_order')->alias(static fn (int $id) => $orders[$id] ?? false);
        $this->bff('', true);
        $this->assertInstanceOf(\WP_Error::class, hwe_scope_guard_single_order(null, null, $this->request('GET', '/WC/V3/Orders/5')));
    }

    public function testPersistentCartIsOffOnlyInAStore(): void
    {
        $this->bff();
        $this->assertTrue(hwe_scope_persistent_cart(true));
        $this->bff('norte');
        $this->assertFalse(hwe_scope_persistent_cart(true));
    }

    public function testStoreApiInAStoreDoesNotWriteTheAccountAddress(): void
    {
        $_SERVER['REQUEST_URI'] = '/wp-json/wc/store/v1/checkout';
        $this->bff();
        $this->assertNull(hwe_scope_block_account_address(null, 7, 'billing_city'), 'el principal escribe como siempre');

        $this->bff('norte');
        $this->assertTrue(hwe_scope_block_account_address(null, 7, 'billing_city'));
        $this->assertTrue(hwe_scope_block_account_address(null, 7, 'shipping_address_1'));
        $this->assertNull(hwe_scope_block_account_address(null, 7, 'first_name'));

        $_SERVER['REQUEST_URI'] = '/wp-json/wc/v3/customers/7';
        $this->assertNull(hwe_scope_block_account_address(null, 7, 'billing_city'), 'fuera de la Store API no se bloquea');
    }

    public function testThePaidStoreOrderAddressIsRememberedForItsScope(): void
    {
        hwe_scope_remember_order_address($this->order('norte', 7));
        $this->assertSame('Envío', $this->userMeta[7]['_hwe_scope_addresses']['norte']['shipping']['city']);

        hwe_scope_remember_order_address($this->order('', 8));
        $this->assertArrayNotHasKey(8, $this->userMeta);
    }

    public function testTheCustomerSeesAndEditsTheScopeAddressInAStore(): void
    {
        $this->userMeta[7]['_hwe_scope_addresses'] = ['norte' => ['billing' => ['city' => 'Norte'], 'shipping' => []]];
        $response = new \WP_REST_Response(['id' => 7, 'billing' => ['city' => 'Principal', 'phone' => '1'], 'shipping' => ['city' => 'Principal']]);

        $this->bff();
        $this->assertSame('Principal', hwe_scope_customer_response($response)->get_data()['billing']['city']);

        $this->bff('norte');
        $data = hwe_scope_customer_response($response)->get_data();
        $this->assertSame(['city' => 'Norte', 'phone' => ''], $data['billing']);
        $this->assertSame(['city' => ''], $data['shipping']);

        $request = $this->request('PUT', '/wc/v3/customers/7', ['billing' => ['city' => 'Nueva'], 'first_name' => 'Ana']);
        $this->assertNull(hwe_scope_customer_update(null, null, $request));
        $this->assertSame('Nueva', $this->userMeta[7]['_hwe_scope_addresses']['norte']['billing']['city']);
        $this->assertArrayNotHasKey('billing', $request->params, 'la cuenta no recibe la dirección');
        $this->assertSame('Ana', $request->params['first_name']);
    }

    public function testTheOrderResponseCarriesItsScope(): void
    {
        $store = hwe_scope_order_response(new \WP_REST_Response(['id' => 5]), $this->order('sur'));
        $this->assertSame('sur', $store->get_data()['hwe_scope']);
        $main = hwe_scope_order_response(new \WP_REST_Response(['id' => 6]), $this->order());
        $this->assertSame('', $main->get_data()['hwe_scope']);
    }
}
