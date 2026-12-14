<?php

declare(strict_types=1);

namespace HWE\Tests\Unit;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Los webhooks de WooCommerce llegan al frontend por la red interna.
 *
 * `setup.sh` crea los webhooks contra `HEADLESS_FRONTEND_INTERNAL_URL` (`http://frontend:3000`),
 * pero WooCommerce entrega con `wp_safe_remote_request()`: `wp_http_validate_url()` rechaza un
 * host que resuelve a una IP privada (salvo `http_request_host_is_external`) y cualquier puerto
 * fuera de 80/443/8080 (salvo `http_allowed_safe_ports`). Cada entrega fallaba con «A valid URL
 * was not provided» y, al quinto fallo, Woo apagaba el webhook sin aviso.
 *
 * `headless-config.php` autoriza SOLO el host y el puerto exactos de la URL interna; el resto de
 * peticiones «seguras» no cambia. Las constantes son globales al proceso: un test por proceso.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class InternalFrontendDeliveryTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Functions\stubs([
            'wp_parse_url' => static fn ($url, $component = -1) => parse_url((string) $url, $component),
            'wp_unslash' => static fn ($v) => $v,
        ]);
        Functions\when('get_option')->justReturn(false);
        $this->loadOwnFile('mu-plugins/headless-config.php');
    }

    public function testTheInternalFrontendHostCountsAsExternal(): void
    {
        define('HEADLESS_FRONTEND_INTERNAL_URL', 'http://frontend:3000');

        $this->assertTrue(hwe_internal_frontend_is_external(false, 'frontend'));
        $this->assertTrue(hwe_internal_frontend_is_external(false, 'FRONTEND'), 'El host no distingue mayúsculas.');
    }

    public function testAnyOtherPrivateHostStaysRejected(): void
    {
        define('HEADLESS_FRONTEND_INTERNAL_URL', 'http://frontend:3000');

        $this->assertFalse(hwe_internal_frontend_is_external(false, 'db'));
        $this->assertFalse(hwe_internal_frontend_is_external(false, '10.0.0.5'));
        $this->assertTrue(hwe_internal_frontend_is_external(true, 'otro'), 'No pisa lo que otro filtro ya permitió.');
    }

    public function testOnlyTheInternalPortIsAddedAndOnlyForItsHost(): void
    {
        define('HEADLESS_FRONTEND_INTERNAL_URL', 'http://frontend:3000/');

        $this->assertSame([80, 443, 8080, 3000], hwe_internal_frontend_safe_ports([80, 443, 8080], 'frontend'));
        $this->assertSame([80, 443, 8080], hwe_internal_frontend_safe_ports([80, 443, 8080], 'redis'));
    }

    public function testWithoutAnExplicitPortTheSchemeDefaultIsUsed(): void
    {
        define('HEADLESS_FRONTEND_INTERNAL_URL', 'https://frontend.internal');

        $this->assertSame([80, 443, 8080], hwe_internal_frontend_safe_ports([80, 443, 8080], 'frontend.internal'));
        $this->assertSame(['host' => 'frontend.internal', 'port' => 443], hwe_internal_frontend_target());
    }

    public function testWithoutTheConstantNothingChanges(): void
    {
        $this->assertNull(hwe_internal_frontend_target());
        $this->assertFalse(hwe_internal_frontend_is_external(false, 'frontend'));
        $this->assertSame([80, 443, 8080], hwe_internal_frontend_safe_ports([80, 443, 8080], 'frontend'));
    }

    public function testAnEmptyOrBrokenConstantChangesNothing(): void
    {
        define('HEADLESS_FRONTEND_INTERNAL_URL', 'frontend');

        $this->assertNull(hwe_internal_frontend_target());
        $this->assertFalse(hwe_internal_frontend_is_external(false, 'frontend'));
    }

    public function testBothFiltersAreRegistered(): void
    {
        $this->assertNotFalse(has_filter('http_request_host_is_external', 'hwe_internal_frontend_is_external'));
        $this->assertNotFalse(has_filter('http_allowed_safe_ports', 'hwe_internal_frontend_safe_ports'));
    }
}
