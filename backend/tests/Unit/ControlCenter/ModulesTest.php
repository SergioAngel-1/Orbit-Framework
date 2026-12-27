<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE\ControlCenter\Modules;
use HWE\Tests\RequiresModules;
use HWE\Tests\TestCase;

/**
 * `Modules`: catálogo de módulos opcionales (id → slug de plugin).
 *
 * La fuente de verdad es si el plugin está activo, no la config almacenada: `wp hwe setup`
 * activa los listados en `modules` y desactiva los demás del catálogo, y la config pública
 * expone el mapa calculado al vuelo. Sin la clave `modules`, el setup no toca ningún plugin.
 */
final class ModulesTest extends TestCase
{
    /** @var list<string> */
    private array $logged = [];
    /** @var list<string> */
    private array $activated = [];
    /** @var list<string> */
    private array $deactivated = [];
    /** @var array<string,mixed> opciones guardadas por el código bajo prueba */
    private array $options = [];

    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('error_log')->alias(function (string $m): bool {
            $this->logged[] = $m;
            return true;
        });
        Functions\when('get_option')->alias(function (string $name, mixed $default = false): mixed {
            return match ($name) {
                'active_plugins' => $GLOBALS['hwe_test_active_plugins'] ?? [],
                Modules::SELECTION_OPTION => array_key_exists('selection', $this->options) ? $this->options['selection'] : $default,
                default => $default,
            };
        });
        Functions\when('update_option')->alias(function (string $name, mixed $value): bool {
            if ($name === Modules::SELECTION_OPTION) {
                $this->options['selection'] = $value;
            }
            return true;
        });
        Functions\when('activate_plugin')->alias(function (string $file): mixed {
            $this->activated[] = $file;
            return null;
        });
        Functions\when('deactivate_plugins')->alias(function (string $file): void {
            $this->deactivated[] = $file;
        });
        Functions\when('is_wp_error')->justReturn(false);
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['hwe_test_active_plugins']);
        parent::tearDown();
    }

    /** @param list<string> $files Archivos de plugin activos (`slug/slug.php`). */
    private function withActivePlugins(string ...$files): void
    {
        $GLOBALS['hwe_test_active_plugins'] = $files;
    }

    // ── catalog ─────────────────────────────────────────────────────────────

    public function testTheCatalogHasTheTwelveIds(): void
    {
        $catalog = Modules::catalog();

        $this->assertSame(
            ['banners', 'shipping', 'product-landing', 'landings', 'consent-log', 'site-reviews', 'coupon-rules', 'customer-identity', 'external-integration', 'loyalty', 'memberships', 'abandoned-carts'],
            array_keys($catalog)
        );
        $this->assertSame('hwe-banners', $catalog['banners']);
        $this->assertSame('hwe-site-reviews', $catalog['site-reviews']);
        $this->assertSame('hwe-loyalty', $catalog['loyalty'], 'El id del módulo es el slug del plugin sin el prefijo `hwe-`.');
        $this->assertSame('hwe-memberships', $catalog['memberships'], 'El id del módulo es el slug del plugin sin el prefijo `hwe-`.');
    }

    public function testTheFilterCanAddAnInstanceModule(): void
    {
        Filters\expectApplied('hwe_modules_catalog')->once()->andReturnUsing(
            static fn (array $core): array => [...$core, 'mi-modulo' => 'hwe-instance-mi-modulo']
        );

        $this->assertSame('hwe-instance-mi-modulo', Modules::catalog()['mi-modulo']);
    }

    public function testARemovedCoreIdIsRestoredAndLogged(): void
    {
        Filters\expectApplied('hwe_modules_catalog')->once()->andReturnUsing(
            static function (array $core): array {
                unset($core['banners']);
                return $core;
            }
        );

        $this->assertSame('hwe-banners', Modules::catalog()['banners']);
        $this->assertCount(1, $this->logged);
        $this->assertStringContainsString('banners', $this->logged[0]);
    }

    public function testANonArrayFilterResultFallsBackToCore(): void
    {
        Filters\expectApplied('hwe_modules_catalog')->once()->andReturn('no-es-un-array');

        $this->assertArrayHasKey('banners', Modules::catalog());
        $this->assertCount(1, $this->logged);
    }

    // ── isActive / activeMap ──────────────────────────────────────────────────

    public function testIsActiveReflectsTheActivePluginsOption(): void
    {
        $this->withActivePlugins('hwe-banners/hwe-banners.php');

        $this->assertTrue(Modules::isActive('banners'));
        $this->assertFalse(Modules::isActive('shipping'));
    }

    public function testAnUnknownIdIsNeverActive(): void
    {
        $this->withActivePlugins('hwe-banners/hwe-banners.php');

        $this->assertFalse(Modules::isActive('no-existe'));
        $this->assertArrayNotHasKey('no-existe', Modules::activeMap());
    }

    public function testActiveMapCoversTheWholeCatalog(): void
    {
        $this->withActivePlugins('hwe-banners/hwe-banners.php');

        $map = Modules::activeMap();

        $this->assertCount(12, $map);
        $this->assertTrue($map['banners']);
        $this->assertFalse($map['shipping']);
        $this->assertFalse($map['loyalty']);
        $this->assertFalse($map['memberships']);
    }

    // ── applySetup ──────────────────────────────────────────────────────────

    public function testApplySetupActivatesTheWantedAndDeactivatesTheRest(): void
    {
        $this->withActivePlugins('hwe-banners/hwe-banners.php', 'hwe-shipping/hwe-shipping.php');

        // `shipping` no está instalado como plugin real, pero `activate_plugin` está simulado:
        // aquí se comprueba el mecanismo, no WordPress. Solo `banners` se quiere.
        $result = Modules::applySetup(['banners']);

        $this->assertSame([], $result['activated']);
        $this->assertSame(['hwe-shipping/hwe-shipping.php'], $this->deactivated);
        $this->assertSame(['shipping'], $result['deactivated']);
    }

    public function testApplySetupActivatesAMissingModule(): void
    {
        $this->withActivePlugins();

        $result = Modules::applySetup(['banners']);

        $this->assertSame(['hwe-banners/hwe-banners.php'], $this->activated);
        $this->assertSame(['banners'], $result['activated']);
        $this->assertSame([], $result['deactivated']);
    }

    public function testUnknownIdsAreIgnoredAndLogged(): void
    {
        $this->withActivePlugins();

        $result = Modules::applySetup(['banners', 'modulo-fantasma-23']);

        $this->assertSame(['banners'], $result['activated']);
        $this->assertCount(1, $this->logged);
        $this->assertStringContainsString('modulo-fantasma-23', $this->logged[0]);
    }

    public function testAFailedActivationDoesNotAbortTheSetup(): void
    {
        $this->withActivePlugins();
        $error = new class {
            public function get_error_message(): string {
                return 'el plugin no está instalado';
            }
        };
        Functions\when('activate_plugin')->alias(function (string $file) use ($error): mixed {
            // Solo falla `banners` (no instalado en este escenario); `shipping` sí se activa.
            if ($file === 'hwe-banners/hwe-banners.php') {
                $this->activated[] = $file;
                return $error;
            }
            $this->activated[] = $file;
            return null;
        });
        Functions\when('is_wp_error')->alias(static fn (mixed $t): bool => $t === $error);

        $result = Modules::applySetup(['banners', 'shipping']);

        $this->assertSame(['shipping'], $result['activated']);
        $this->assertCount(1, $this->logged);
        $this->assertStringContainsString('banners', $this->logged[0]);
    }

    // ── elección de la instancia (qué módulos lleva) ────────────────────────

    #[RequiresModules('loyalty')]
    public function testWithoutASelectionEveryModuleIsSelectedAndNothingIsHidden(): void
    {
        $plugins = ['hwe-loyalty/hwe-loyalty.php' => ['Name' => 'HWE Loyalty'], 'woocommerce/woocommerce.php' => ['Name' => 'WooCommerce']];

        $this->assertNull(Modules::selection());
        $this->assertTrue(Modules::isSelected('loyalty'));
        $this->assertSame($plugins, Modules::hideUnselected($plugins), 'Una instancia que nunca eligió sigue como antes.');
        $this->assertTrue(Modules::isInstalled('loyalty'), 'El plugin está en el repo.');
    }

    public function testApplySetupStoresTheSelectionInCatalogOrder(): void
    {
        $this->withActivePlugins();

        Modules::applySetup(['consent-log', 'shipping', 'fantasma-sel']);

        $this->assertSame(['shipping', 'consent-log'], $this->options['selection']);
        $this->assertTrue(Modules::isSelected('shipping'));
        $this->assertFalse(Modules::isSelected('loyalty'));
    }

    public function testAnEmptyListSelectsNothing(): void
    {
        $this->withActivePlugins();

        Modules::applySetup([]);

        $this->assertSame([], $this->options['selection']);
        $this->assertFalse(Modules::isSelected('banners'));
    }

    #[RequiresModules('shipping')]
    public function testAnUnselectedModuleIsHiddenFromPluginsAndFromTheControlCenter(): void
    {
        $this->options['selection'] = ['shipping', 'consent-log'];
        $plugins = [
            'hwe-loyalty/hwe-loyalty.php' => ['Name' => 'HWE Loyalty'],
            'hwe-shipping/hwe-shipping.php' => ['Name' => 'HWE Shipping'],
            'hwe-instance-tienda/hwe-instance-tienda.php' => ['Name' => 'Instancia'],
            'woocommerce/woocommerce.php' => ['Name' => 'WooCommerce'],
        ];

        $this->assertSame(
            ['hwe-shipping/hwe-shipping.php', 'hwe-instance-tienda/hwe-instance-tienda.php', 'woocommerce/woocommerce.php'],
            array_keys(Modules::hideUnselected($plugins)),
            'Solo desaparecen los módulos del catálogo no elegidos; terceros y plugins propios no se tocan.'
        );
        $this->assertFalse(Modules::isInstalled('loyalty'), 'Sin elegir, el Control Center no le da entrada.');
        $this->assertTrue(Modules::isInstalled('shipping'));
        $this->assertArrayHasKey('loyalty', Modules::activeMap(), 'La config pública conserva todos los ids.');
    }

    public function testActivatingAnUnselectedModuleIsRefused(): void
    {
        $this->options['selection'] = ['shipping'];
        Functions\when('__')->returnArg();
        Functions\expect('wp_die')->once()->with(\Mockery::pattern('/«loyalty» no forma parte de esta instancia/'));

        Modules::guardActivation('hwe-loyalty/hwe-loyalty.php');
    }

    public function testActivatingASelectedModuleOrAnyOtherPluginIsAllowed(): void
    {
        $this->options['selection'] = ['shipping'];
        Functions\expect('wp_die')->never();

        Modules::guardActivation('hwe-shipping/hwe-shipping.php');
        Modules::guardActivation('woocommerce/woocommerce.php');
        $this->addToAssertionCount(1);
    }

    public function testAModuleThatAnActivePluginRequiresIsKeptAndStaysSelected(): void
    {
        $this->withActivePlugins('hwe-shipping/hwe-shipping.php', 'hwe-loyalty/hwe-loyalty.php', 'hwe-instance-tienda/hwe-instance-tienda.php');
        Functions\when('get_plugins')->justReturn([
            'hwe-instance-tienda/hwe-instance-tienda.php' => ['Name' => 'Instancia', 'RequiresPlugins' => 'woocommerce, hwe-shipping'],
            'hwe-shipping/hwe-shipping.php' => ['Name' => 'HWE Shipping', 'RequiresPlugins' => ''],
            'hwe-loyalty/hwe-loyalty.php' => ['Name' => 'HWE Loyalty', 'RequiresPlugins' => 'woocommerce'],
        ]);

        $result = Modules::applySetup(['banners']);

        $this->assertSame(['loyalty'], $result['deactivated'], 'Lo que nadie exige se desactiva.');
        $this->assertSame(['shipping' => ['hwe-instance-tienda/hwe-instance-tienda.php']], $result['kept']);
        $this->assertNotContains('hwe-shipping/hwe-shipping.php', $this->deactivated, 'Apagarlo dejaría al plugin de la instancia sin su dependencia.');
        $this->assertSame(['banners', 'shipping'], $this->options['selection'], 'Y sigue elegido: no desaparece de Plugins.');
        $this->assertNotEmpty(array_filter($this->logged, static fn (string $m): bool => str_contains($m, '«shipping»') && str_contains($m, 'Requires Plugins')));
    }

    public function testTheKeepIsTransitive(): void
    {
        $this->withActivePlugins('hwe-shipping/hwe-shipping.php', 'hwe-memberships/hwe-memberships.php', 'hwe-instance-tienda/hwe-instance-tienda.php');
        Functions\when('get_plugins')->justReturn([
            'hwe-instance-tienda/hwe-instance-tienda.php' => ['RequiresPlugins' => 'hwe-memberships'],
            'hwe-memberships/hwe-memberships.php' => ['RequiresPlugins' => 'hwe-shipping'],
            'hwe-shipping/hwe-shipping.php' => ['RequiresPlugins' => ''],
        ]);

        $result = Modules::applySetup([]);

        $this->assertSame([], $result['deactivated']);
        $this->assertSame(['shipping', 'memberships'], array_values(array_intersect(array_keys(Modules::catalog()), array_keys($result['kept']))));
    }

    // ── revalidación al activar/desactivar a mano ───────────────────────────

    public function testTogglingACatalogPluginRevalidatesConfigCatalogAndMemberships(): void {
        $tags = [];
        \Patchwork\redefine(
            \HWE\ControlCenter\Revalidation::class . '::trigger',
            function (string $tag = 'site-config') use (&$tags): void {
                $tags[] = $tag;
            }
        );

        Modules::onPluginToggled('hwe-banners/hwe-banners.php');
        Modules::onPluginToggled('woocommerce/woocommerce.php');

        $this->assertSame(
            ['site-config', 'products', 'memberships'],
            $tags,
            'Alternar un módulo cambia la config, el catálogo (membresías restringe fichas) y los niveles; un plugin ajeno no revalida.'
        );
    }
}
