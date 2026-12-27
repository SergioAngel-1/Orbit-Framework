<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE\ControlCenter\ModulePanel;
use HWE\ControlCenter\Modules;
use HWE\ControlCenter\PanelLayout;
use HWE\ControlCenter\PanelMap;
use HWE\Tests\RequiresModules;
use HWE\Tests\TestCase;

/**
 * `ModulePanel`: el grupo «Módulos» del panel, generado desde el catálogo de módulos.
 *
 * Lo que importa: que la lista no se escriba a mano (una entrada por módulo del catálogo con su
 * plugin instalado, también los de una instancia), que el interruptor sea la activación del
 * plugin (y que un fallo de WordPress no cambie nada y se cuente), que un módulo `locked` no se
 * pueda desactivar desde el panel y que una instancia declare su entrada con `hwe_modules_panel`.
 *
 * Los plugins del núcleo están en el repo (`wp-content/plugins/hwe-*`): cuentan como instalados.
 * Uno de instancia solo lo está si está activo (su carpeta no existe aquí).
 */
final class ModulePanelTest extends TestCase
{
    /** @var list<string> */
    private array $logged = [];
    /** @var list<string> */
    private array $activePlugins = [];
    /** @var list<string> */
    private array $calls = [];

    protected function setUp(): void
    {
        parent::setUp();
        Functions\stubs([
            '__' => static fn ($v) => $v,
            'esc_attr' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_html' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_html__' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_url' => static fn ($v) => (string) $v,
            'admin_url' => static fn ($p = '') => 'https://tienda.example/wp-admin/' . ltrim((string) $p, '/'),
        ]);
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('error_log')->alias(function (string $m): bool {
            $this->logged[] = $m;
            return true;
        });
        Functions\when('get_option')->alias(fn (string $name, mixed $default = false): mixed => $name === 'active_plugins' ? $this->activePlugins : $default);
        Functions\when('activate_plugin')->alias(function (string $file): mixed {
            $this->calls[] = 'activate:' . $file;
            $this->activePlugins[] = $file;
            return null;
        });
        Functions\when('deactivate_plugins')->alias(function (string $file): void {
            $this->calls[] = 'deactivate:' . $file;
            $this->activePlugins = array_values(array_diff($this->activePlugins, [$file]));
        });
        Functions\when('is_wp_error')->justReturn(false);
    }

    /** Catálogo con dos módulos de instancia: uno con su plugin activo y otro sin instalar. */
    private function withInstanceModules(): void
    {
        Filters\expectApplied('hwe_modules_catalog')->andReturnUsing(static function (array $catalog): array {
            $catalog['audios'] = 'hwe-instance-audios';
            $catalog['fantasma'] = 'hwe-instance-fantasma';
            return $catalog;
        });
        $this->activePlugins[] = 'hwe-instance-audios/hwe-instance-audios.php';
    }

    /** El caso que lo motivó: una entrada que es solo un acceso, bloqueada y sin campos. */
    private function declareAudioLibrary(): void
    {
        Filters\expectApplied('hwe_modules_panel')->andReturnUsing(static function (array $modules): array {
            $modules['audios'] = [
                'label' => 'Biblioteca de audios',
                'icon' => 'dashicons-format-audio',
                'intro' => 'Los audios se gestionan desde su propio menú.',
                'locked' => true,
                'links' => [
                    ['label' => 'Administrar audios', 'url' => 'edit.php?post_type=instance_audio'],
                ],
            ];
            return $modules;
        });
    }

    // ── la lista sale del catálogo ──────────────────────────────────────────

    #[RequiresModules()]
    public function testTheListIsGeneratedFromTheCatalogWithOneEntryPerInstalledModule(): void
    {
        $this->withInstanceModules();
        $tabs = ModulePanel::tabs(PanelMap::coreTabs());

        $ids = array_column($tabs, 'module_id');
        foreach (Modules::CORE_IDS as $id) {
            $this->assertContains($id, $ids, "«{$id}» (plugin en el repo) tiene su entrada.");
        }
        $this->assertContains('audios', $ids, 'Un módulo de instancia entra sin tocar PanelMap.');
        $this->assertSame('audios', array_key_last($tabs), 'Los de la instancia van tras los del núcleo.');
        foreach ($tabs as $key => $tab) {
            $this->assertTrue($tab['module'], "«{$key}» va bajo «Módulos».");
            $this->assertSame('business', $tab['layer']);
            $this->assertStringStartsWith('dashicons-', $tab['icon']);
        }
    }

    public function testAModuleWithoutItsPluginInstalledHasNoEntry(): void
    {
        $this->withInstanceModules();
        $tabs = ModulePanel::tabs(PanelMap::coreTabs());

        $this->assertNotContains('fantasma', array_column($tabs, 'module_id'));
        $this->assertFalse(Modules::isInstalled('fantasma'));
        $this->assertFalse(Modules::isInstalled('no-esta-en-el-catalogo'));
    }

    #[RequiresModules('shipping')]
    public function testAModuleWhoseIdIsACoreTabGetsAPrefixedKey(): void
    {
        $tabs = PanelMap::tabs();

        $this->assertSame('Envíos', $tabs['shipping']['label'], 'La pestaña del núcleo no se pisa.');
        $this->assertSame('shipping', $tabs['module-shipping']['module_id']);
        $this->assertArrayNotHasKey('module', $tabs['shipping']);
    }

    #[RequiresModules()]
    public function testModuleTabsCloseTheBusinessLayer(): void
    {
        $keys = array_keys(PanelMap::tabs());

        $this->assertSame('loyalty', $keys[array_search('support', $keys, true) + 1]);
        $this->assertSame('brand', $keys[array_search('external-integration', $keys, true) + 1]);
    }

    // ── el descriptor de una instancia ──────────────────────────────────────

    public function testAnInstanceDeclaresItsEntryWithTheFilter(): void
    {
        $this->withInstanceModules();
        $this->declareAudioLibrary();

        $tab = ModulePanel::tabs(PanelMap::coreTabs())['audios'];
        $this->assertSame('Biblioteca de audios', $tab['label']);
        $this->assertSame('dashicons-format-audio', $tab['icon']);
        $this->assertSame('Los audios se gestionan desde su propio menú.', $tab['intro']);

        $extras = ModulePanel::sections(['audios' => $tab]);
        $titles = array_column($extras['audios'], 'title');
        $this->assertSame(['Estado del módulo', 'Accesos'], $titles);
        $this->assertStringContainsString(
            'href="https://tienda.example/wp-admin/edit.php?post_type=instance_audio" class="button button-secondary">Administrar audios</a>',
            $extras['audios'][1]['html']
        );
    }

    public function testALockedActiveModuleShowsAsActiveWithoutAnOperableToggle(): void
    {
        $this->withInstanceModules();
        $this->declareAudioLibrary();
        $tab = ModulePanel::tabs(PanelMap::coreTabs())['audios'];

        $status = ModulePanel::sections(['audios' => $tab])['audios'][0]['html'];
        $this->assertStringContainsString('hwe-status--ok', $status);
        $this->assertMatchesRegularExpression('/<input type="checkbox" id="hwe-module-audios" disabled checked>/', $status);
        $this->assertStringNotContainsString('hwe_modules[audios]', $status);
        $this->assertStringNotContainsString('hwe_modules_shown', $status, 'Sin interruptor operable no hay nada que guardar.');
    }

    #[RequiresModules('banners')]
    public function testAnInactiveModuleHasAnOperableToggleAndNoLinks(): void
    {
        $tabs = PanelMap::tabs();
        $extras = ModulePanel::sections(['banners' => $tabs['banners']])['banners'];

        $this->assertCount(1, $extras, 'Sin el módulo activo no se ofrecen sus pantallas.');
        $status = $extras[0]['html'];
        $this->assertSame('start', $extras[0]['position']);
        $this->assertStringContainsString('hwe-status--warn', $status);
        $this->assertStringContainsString('<input type="hidden" name="hwe_modules_shown[]" value="banners">', $status);
        $this->assertStringContainsString('<input type="checkbox" id="hwe-module-banners" name="hwe_modules[banners]" value="1">', $status);
    }

    public function testBannersKeepsItsManageLinkWhenActive(): void
    {
        $this->activePlugins[] = 'hwe-banners/hwe-banners.php';
        $extras = ModulePanel::sections(['banners' => PanelMap::tabs()['banners']])['banners'];

        $this->assertStringContainsString('name="hwe_modules[banners]" value="1" checked>', $extras[0]['html']);
        $this->assertSame('Accesos', $extras[1]['title']);
        $this->assertStringContainsString('edit.php?post_type=hwe_banner" class="button button-secondary">Administrar banners</a>', $extras[1]['html']);
    }

    #[RequiresModules('banners')]
    public function testWithoutPermissionToManagePluginsTheToggleIsDisabled(): void
    {
        Functions\when('current_user_can')->alias(static fn (string $cap): bool => $cap !== 'activate_plugins');
        $status = ModulePanel::sections(['banners' => PanelMap::tabs()['banners']])['banners'][0]['html'];

        $this->assertStringContainsString('id="hwe-module-banners" disabled>', $status);
        $this->assertStringNotContainsString('hwe_modules_shown', $status);
    }

    public function testAMalformedDescriptorKeepsItsDefaultsAndUnknownIdsAreLogged(): void
    {
        Filters\expectApplied('hwe_modules_panel')->andReturnUsing(static function (array $modules): array {
            $modules['banners']['icon'] = 'fa-image" onmouseover="x';
            $modules['banners']['label'] = '';
            $modules['banners']['links'] = [['label' => 'Sin URL'], ['label' => 'Bien', 'url' => 'edit.php?post_type=hwe_banner']];
            $modules['desconocido-panel'] = ['label' => 'Nadie'];
            return $modules;
        });

        $banners = ModulePanel::descriptors()['banners'];
        $this->assertSame('dashicons-images-alt2', $banners['icon']);
        $this->assertSame('Banners', $banners['label']);
        $this->assertSame(['Bien'], array_column($banners['links'], 'label'));
        $this->assertArrayNotHasKey('desconocido-panel', ModulePanel::descriptors());
        $this->assertNotEmpty(array_filter($this->logged, static fn (string $m): bool => str_contains($m, '«desconocido-panel»')));
    }

    // ── el interruptor es la activación del plugin ──────────────────────────

    public function testTheAbandonedCartsPanelIsLinked(): void
    {
        $this->assertSame(
            ['admin.php?page=hwe-abandoned-carts'],
            array_column(ModulePanel::descriptors()['abandoned-carts']['links'], 'url')
        );
    }

    #[RequiresModules('banners', 'shipping', 'loyalty')]
    public function testTheToggleActivatesAndDeactivatesThePlugin(): void
    {
        $this->activePlugins = ['hwe-loyalty/hwe-loyalty.php'];

        $result = ModulePanel::applyFromPost([
            'hwe_modules_shown' => ['banners', 'loyalty', 'shipping'],
            'hwe_modules' => ['banners' => '1', 'shipping' => '0'],
        ]);

        $this->assertSame(['banners'], $result['activated']);
        $this->assertSame(['loyalty'], $result['deactivated']);
        $this->assertSame([], $result['failed']);
        $this->assertSame(['activate:hwe-banners/hwe-banners.php', 'deactivate:hwe-loyalty/hwe-loyalty.php'], $this->calls, 'Lo que ya estaba como se pide no se toca.');
        $this->assertStringContainsString('Módulos activados: Banners.', ModulePanel::notices($result));
        $this->assertStringContainsString('Módulos desactivados: Fidelización.', ModulePanel::notices($result));
    }

    #[RequiresModules('loyalty')]
    public function testAFailedActivationIsReportedAndLeavesTheStateAsItWas(): void
    {
        $error = new \WP_Error('plugin_missing_dependencies', 'El plugin <strong>HWE Loyalty</strong> requiere WooCommerce.');
        Functions\when('activate_plugin')->alias(function (string $file) use ($error): mixed {
            $this->calls[] = 'activate:' . $file;
            return $error;
        });
        Functions\when('is_wp_error')->alias(static fn (mixed $v): bool => $v instanceof \WP_Error);

        $result = ModulePanel::applyFromPost([
            'hwe_modules_shown' => ['loyalty'],
            'hwe_modules' => ['loyalty' => '1'],
        ]);

        $this->assertSame([], $result['activated']);
        $this->assertSame(['loyalty' => 'El plugin HWE Loyalty requiere WooCommerce.'], $result['failed']);
        $this->assertFalse(Modules::isActive('loyalty'));
        $notices = ModulePanel::notices($result);
        $this->assertStringContainsString('notice-warning', $notices);
        $this->assertStringContainsString('El módulo «Fidelización» sigue como estaba: El plugin HWE Loyalty requiere WooCommerce.', $notices);
    }

    public function testALockedModuleIsNeverDeactivatedFromThePanel(): void
    {
        $this->withInstanceModules();
        $this->declareAudioLibrary();

        $result = ModulePanel::applyFromPost([
            'hwe_modules_shown' => ['audios'],
            'hwe_modules' => [],
        ]);

        $this->assertSame([], $this->calls, 'Ni un POST manipulado lo desactiva.');
        $this->assertSame([], $result['deactivated']);
        $this->assertTrue(Modules::isActive('audios'));
    }

    public function testWithoutPermissionNothingIsTouchedAndItSaysSo(): void
    {
        Functions\when('current_user_can')->alias(static fn (string $cap): bool => $cap !== 'activate_plugins');

        $result = ModulePanel::applyFromPost(['hwe_modules_shown' => ['banners'], 'hwe_modules' => ['banners' => '1']]);

        $this->assertTrue($result['denied']);
        $this->assertSame([], $this->calls);
        $this->assertStringContainsString('exige ese permiso', ModulePanel::notices($result));
    }

    public function testAPostWithoutModuleTogglesTouchesNothing(): void
    {
        $result = ModulePanel::applyFromPost(['hwe_config' => []]);

        $this->assertSame(['activated' => [], 'deactivated' => [], 'failed' => [], 'denied' => false], $result);
        $this->assertSame('', ModulePanel::notices($result));
        $this->assertSame([], $this->calls);
    }

    public function testUnknownOrUninstalledIdsInThePostAreIgnored(): void
    {
        $this->withInstanceModules();

        ModulePanel::applyFromPost([
            'hwe_modules_shown' => ['fantasma', 'woocommerce', ['x']],
            'hwe_modules' => ['fantasma' => '1', 'woocommerce' => '1'],
        ]);

        $this->assertSame([], $this->calls);
    }

    // ── colocación de campos ────────────────────────────────────────────────

    public function testTheStatusGoesFirstAndAFieldCanTargetAModuleTabByItsId(): void
    {
        $this->withInstanceModules();
        $schema = [
            'instance' => [
                'type' => 'group',
                'label' => 'Instancia',
                'children' => [
                    'volume' => ['type' => 'text', 'label' => 'Volumen', 'panel' => ['tab' => 'audios', 'section' => 'Reproductor']],
                    'rate' => ['type' => 'text', 'label' => 'Tarifa', 'panel' => ['tab' => 'shipping', 'section' => 'Extra']],
                ],
            ],
        ];
        $map = PanelMap::tabs();
        $fragments = [
            'instance' => ['html' => '', 'bare' => '', 'group' => true],
            'instance.volume' => ['html' => '<p>vol</p>', 'bare' => '<p>vol</p>', 'group' => false],
            'instance.rate' => ['html' => '<p>rate</p>', 'bare' => '<p>rate</p>', 'group' => false],
        ];
        $result = PanelLayout::compose($schema, $fragments, [
            'audios' => [
                ['title' => 'Accesos', 'intro' => '', 'html' => 'a'],
                ['title' => 'Estado del módulo', 'intro' => '', 'html' => 's', 'position' => 'start'],
            ],
        ], $map);

        $this->assertSame(['Estado del módulo', 'Reproductor', 'Accesos'], array_column($result['tabs']['audios']['sections'], 'title'));
        $this->assertArrayNotHasKey('position', $result['tabs']['audios']['sections'][0]);
        $this->assertSame(['Extra'], array_column($result['tabs']['shipping']['sections'], 'title'), '`panel.tab = shipping` es la pestaña del núcleo, no la del módulo.');
        $this->assertArrayNotHasKey('module-shipping', $result['tabs'], 'Sin su sección de estado ni campos, la del módulo no sale.');
    }

    public function testBannersEnabledFallsBackToTheStoreTabWithoutThePlugin(): void
    {
        $map = PanelMap::tabs();
        unset($map['banners']);
        $schema = ['banners' => ['type' => 'group', 'label' => 'Banners', 'children' => ['enabled' => ['type' => 'boolean', 'label' => 'Activar']]]];
        $fragments = [
            'banners' => ['html' => '', 'bare' => '', 'group' => true],
            'banners.enabled' => ['html' => '<p>en</p>', 'bare' => '<p>en</p>', 'group' => false],
        ];

        $result = PanelLayout::compose($schema, $fragments, [], $map);

        $this->assertStringContainsString('<p>en</p>', $result['tabs']['store']['sections'][0]['html']);
        $this->assertArrayNotHasKey('instance', $result['tabs']);
    }
}
