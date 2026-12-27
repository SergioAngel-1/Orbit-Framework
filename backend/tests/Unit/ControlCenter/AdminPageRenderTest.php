<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE\ControlCenter\AdminNotices;
use HWE\ControlCenter\AdminPage;
use HWE\ControlCenter\PanelNotices;
use HWE\Tests\RequiresModules;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * El marco de la página «HWE Config»: navegación en tres capas, un panel por pestaña, barra de
 * guardado y formularios de acciones FUERA del formulario principal.
 *
 * Es una prueba de marcado, no visual: cómo se ve (colores, 390 y 1280 px) se mira en el navegador.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class AdminPageRenderTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir() . '/hwe-page-' . bin2hex(random_bytes(5));
        mkdir($this->dir, 0700, true);
        define('HWE_BACKUPS_DIR', $this->dir);
        $_SERVER['REQUEST_METHOD'] = 'GET';
        $_GET = [];
        $_POST = [];

        Functions\stubs([
            'esc_attr' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_html' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_textarea' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_url' => static fn ($v) => (string) $v,
            'esc_html__' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_attr__' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_html_e' => static function ($v): void { echo htmlspecialchars((string) $v, ENT_QUOTES); },
            'esc_attr_e' => static function ($v): void { echo htmlspecialchars((string) $v, ENT_QUOTES); },
            '__' => static fn ($v) => $v,
            'wp_unslash' => static fn ($v) => $v,
            'sanitize_text_field' => static fn ($v) => is_string($v) ? trim($v) : '',
            'current_user_can' => static fn () => true,
            'admin_url' => static fn ($p = '') => 'https://tienda.example/wp-admin/' . ltrim((string) $p, '/'),
            'rest_url' => static fn ($p = '') => 'https://tienda.example/wp-json/' . ltrim((string) $p, '/'),
            'wp_create_nonce' => static fn ($a = '') => 'nonce-' . $a,
            'add_query_arg' => static fn (...$a) => 'https://tienda.example/wp-admin/admin-post.php?x=1',
            'size_format' => static fn ($v) => (string) $v . ' B',
            'wp_date' => static fn ($f, $t) => date((string) $f, (int) $t),
            'wp_get_current_user' => static fn () => (object) ['user_email' => 'dueno@tienda.example'],
            'is_plugin_active' => static fn () => true,
            'get_current_user_id' => static fn () => 7,
            'delete_transient' => static fn () => true,
            'selected' => static fn () => '',
            'checked' => static fn () => '',
        ]);
        Functions\when('wp_nonce_field')->alias(static function (): void {
            echo '<input type="hidden" name="hwe_nonce" value="n">';
        });
        Functions\when('get_option')->alias(static fn (string $key, mixed $default = false): mixed => $default);
        Functions\when('get_transient')->justReturn(false);
        Functions\when('error_log')->justReturn(true);
    }

    protected function tearDown(): void
    {
        // Sin `$dir`, el test se saltó en el setUp base (#[RequiresModules]) antes de crearlo.
        if (isset($this->dir)) {
            foreach (glob($this->dir . '/*') ?: [] as $path) {
                is_file($path) && unlink($path);
            }
            rmdir($this->dir);
        }
        parent::tearDown();
    }

    private function page(): string
    {
        ob_start();
        AdminPage::renderPage();
        return (string) ob_get_clean();
    }

    #[RequiresModules()]
    public function testTheNavigationHasTheThreeLayersAndTheModuleSubheading(): void
    {
        $html = $this->page();

        preg_match_all('/<h2 class="hwe-nav__layer">([^<]+)<\/h2>/', $html, $layers);
        $this->assertSame(['Negocio', 'Marca y visibilidad', 'Puesta en marcha'], $layers[1]);
        $this->assertStringContainsString('<h3 class="hwe-nav__sub">Módulos</h3>', $html);

        preg_match_all('/data-hwe-tab="([a-z-]+)"/', $html, $tabs);
        $this->assertSame(
            [
                'store', 'payments', 'shipping', 'support',
                // «Módulos»: uno por plugin instalado (los doce del núcleo están en el repo), generados.
                'loyalty', 'memberships', 'landings', 'banners', 'module-shipping', 'site-reviews', 'coupon-rules',
                'product-landing', 'customer-identity', 'consent-log', 'abandoned-carts', 'external-integration',
                'brand', 'search', 'site', 'email', 'marketing', 'services', 'backups',
            ],
            $tabs[1],
            'Sin campos de instancia salen las pestañas del núcleo y una por módulo instalado, aunque no tenga campos.'
        );
        $this->assertSame(count($tabs[1]), preg_match_all('/<section class="hwe-panel"/', $html), 'Un panel por pestaña.');
    }

    public function testAnInstanceModuleIsAnEntryUnderModulesAndOneWithoutItsPluginIsNot(): void
    {
        Filters\expectApplied('hwe_modules_catalog')->andReturnUsing(static function (array $catalog): array {
            $catalog['audios'] = 'hwe-instance-audios';
            $catalog['fantasma'] = 'hwe-instance-fantasma';
            return $catalog;
        });
        Filters\expectApplied('hwe_modules_panel')->andReturnUsing(static function (array $modules): array {
            $modules['audios'] = [
                'label' => 'Biblioteca de audios',
                'icon' => 'dashicons-format-audio',
                'locked' => true,
                'links' => [['label' => 'Administrar audios', 'url' => 'edit.php?post_type=instance_audio']],
            ];
            return $modules;
        });
        Functions\when('get_option')->alias(static fn (string $key, mixed $default = false): mixed => $key === 'active_plugins'
            ? ['hwe-instance-audios/hwe-instance-audios.php']
            : $default);

        $html = $this->page();

        $this->assertMatchesRegularExpression('/data-hwe-tab="audios">\s*<span class="dashicons dashicons-format-audio" aria-hidden="true"><\/span><span class="hwe-nav__label">Biblioteca de audios<\/span>/', $html);
        $this->assertStringNotContainsString('data-hwe-tab="fantasma"', $html);
        $this->assertLessThan(strpos($html, '<h2 class="hwe-nav__layer">Marca y visibilidad</h2>'), strpos($html, 'data-hwe-tab="audios"'), 'Va bajo «Módulos», en «Negocio».');

        $panel = $this->panel($html, 'audios');
        $this->assertStringContainsString('id="hwe-module-audios" disabled checked>', $panel);
        $this->assertStringContainsString('edit.php?post_type=instance_audio" class="button button-secondary">Administrar audios</a>', $panel);
        $this->assertSame(2, preg_match_all('/<details class="hwe-section"/', $panel), 'Solo estado y accesos: sin campos.');
    }

    #[RequiresModules()]
    public function testOnlyTheOpenPanelIsVisibleAndTheNavMarksIt(): void
    {
        $html = $this->page();

        $this->assertSame(1, preg_match_all('/aria-current="true"/', $html));
        $this->assertStringContainsString('data-hwe-tab="store" aria-current="true"', $html);
        $this->assertSame(22, preg_match_all('/<section class="hwe-panel"[^>]* hidden>/', $html));
    }

    public function testAnActionRedirectOpensItsOwnTab(): void
    {
        $_GET = ['hwe_smtp_test' => 'sent', 'hwe_smtp_test_tpl' => 'basic'];
        $html = $this->page();

        $this->assertStringContainsString('data-hwe-initial-tab="email"', $html);
        $this->assertStringContainsString('data-hwe-tab="email" aria-current="true"', $html);
        $this->assertStringContainsString('notice-success', $html);
    }

    public function testThereIsExactlyOnePrimaryButtonAndItSavesTheMainForm(): void
    {
        $html = $this->page();

        $this->assertSame(1, preg_match_all('/button-primary/', $html));
        $this->assertStringContainsString('class="button button-primary hwe-savebar__btn"', $html);
        $this->assertStringContainsString('data-clean=', $html, 'La barra de guardado lleva sus textos para admin.js.');
    }

    public function testTheSideColumnHoldsTheWebCardTheNoticesAndTheSaveBarOutsideTheMainForm(): void
    {
        $html = $this->page();

        $side = strpos($html, '<div class="hwe-side">');
        $info = strpos($html, '<div class="hwe-side__info" role="region"');
        $web = strpos($html, '<div class="hwe-web"');
        $marker = strpos($html, '<hr class="wp-header-end">');
        $bar = strpos($html, '<div class="hwe-savebar">');
        $form = strpos($html, '<form id="hwe-config-form"');
        foreach (compact('side', 'info', 'web', 'marker', 'bar', 'form') as $name => $at) {
            $this->assertNotFalse($at, "Existe «{$name}».");
        }

        $this->assertTrue($side < $info && $info < $web && $web < $marker && $marker < $bar, 'Lateral: tarjeta, marca de avisos y barra.');
        $this->assertLessThan($form, $bar, 'La lateral va antes del formulario: la tarjeta tiene el suyo y no puede anidarse.');
        $this->assertSame(1, substr_count($html, 'wp-header-end'), 'Una sola marca: `common.js` usa todas las que encuentre.');
        $this->assertStringNotContainsString('hwe-web', substr($html, 0, $side), 'La cabecera ya no lleva el estado de la web.');
        $this->assertStringContainsString('<button type="submit" form="hwe-config-form" name="submit"', $html, 'Guardar está fuera del formulario y lo referencia.');
        $this->assertStringNotContainsString('class="hwe-feedback"', $html, 'Sin una acción previa no hay hueco de resultado.');
    }

    public function testCapturedAdminNoticesArePrintedInTheSideColumnBeforeTheHeaderEndMarker(): void
    {
        PanelNotices::start();
        echo '<div class="notice notice-warning"><p>Falta el segundo factor.</p></div>';
        PanelNotices::stop();

        $html = $this->page();

        $notice = strpos($html, 'Falta el segundo factor.');
        $this->assertNotFalse($notice);
        $this->assertGreaterThan(strpos($html, '<div class="hwe-web"'), $notice, 'Debajo del estado de la web...');
        $this->assertLessThan(strpos($html, '<hr class="wp-header-end">'), $notice, '...y antes de la marca, para que `common.js` no los reordene.');
        $this->assertSame(1, substr_count($html, 'Falta el segundo factor.'));
    }

    public function testTheResultOfASaveStaysAboveTheSettingsAndIsAnnounced(): void
    {
        Functions\when('get_transient')->alias(static fn (string $key): mixed => $key === 'hwe_cc_saved_notice_7'
            ? AdminNotices::notice('error', 'No se guardó nada.')
            : false);

        $html = $this->page();

        $feedback = strpos($html, '<div class="hwe-feedback">');
        $this->assertNotFalse($feedback);
        $this->assertLessThan(strpos($html, '<div class="hwe-side">'), $feedback, 'Primero en el documento: no se pierde bajo los avisos.');
        $this->assertStringContainsString('<div class="hwe-feedback"><div class="notice notice-error inline is-dismissible" role="alert"><p>No se guardó nada.</p></div></div>', $html);
    }

    public function testEveryTitledSectionFoldsAndStartsOpenWhileNestedBlocksStartClosed(): void
    {
        $html = $this->page();

        preg_match_all('/<details class="(hwe-section[^"]*)" data-hwe-fold( open)?>/', $html, $sections, PREG_SET_ORDER);
        $this->assertGreaterThan(15, count($sections), 'Cada sección con título es un <details>.');
        foreach ($sections as $section) {
            $this->assertSame(' open', $section[2], 'Las secciones de primer nivel arrancan abiertas.');
        }
        $this->assertSame(
            count($sections),
            preg_match_all('/<summary class="hwe-section__head"><h3 id="hwe-panel-[a-z-]+-s\d+">/', $html),
            'Su cabecera pulsable es el <summary> con el título.'
        );

        preg_match_all('/<details class="hwe-subgroup" data-hwe-fold([^>]*)>/', $html, $groups);
        $this->assertGreaterThan(8, count($groups[0]), 'Sedes y credenciales de pasarela son bloques anidados.');
        foreach ($groups[1] as $attrs) {
            $this->assertStringNotContainsString(' open', $attrs, 'Los subgrupos arrancan plegados.');
        }
        $this->assertStringNotContainsString('<h4 class="hwe-subgroup-title">', preg_replace('/<summary.*?<\/summary>/s', '', $html), 'El título de un bloque anidado vive en su <summary>.');
    }

    public function testFoldAllButtonSitsUnderSaveAndStartsHiddenUntilTheScriptRuns(): void
    {
        $html = $this->page();

        $save = strpos($html, 'class="button button-primary hwe-savebar__btn"');
        $fold = strpos($html, 'data-hwe-fold-all');
        $this->assertNotFalse($fold);
        $this->assertGreaterThan($save, $fold, 'Va debajo de «Guardar configuración».');
        $this->assertSame(1, preg_match_all('/data-hwe-fold-all/', $html), 'Uno solo para todo el panel: actúa sobre la pestaña activa.');
        $this->assertStringContainsString('data-open="Abrir todo" data-close="Colapsar todo" hidden>Abrir todo</button>', $html);
        $this->assertSame(1, preg_match_all('/button-primary/', $html), 'Sigue habiendo un único botón primario.');
    }

    public function testTabsWithTranslatableFieldsGetALanguageSwitchOfTheRealLanguages(): void
    {
        $html = $this->page();

        $this->assertStringContainsString('data-hwe-default-lang="es"', $html);
        $brand = $this->panel($html, 'brand');
        $this->assertStringContainsString('data-hwe-lang-switch', $brand);
        $this->assertStringContainsString('data-hwe-lang="es" aria-pressed="true">ES</button>', $brand);
        $this->assertStringContainsString('data-hwe-lang="en" aria-pressed="false">EN</button>', $brand);
        $this->assertStringContainsString('data-ref-label="Original en ES"', $brand);
        $this->assertStringContainsString('data-hwe-lang-switch', $this->panel($html, 'support'), 'Las preguntas frecuentes se traducen.');
        $this->assertStringNotContainsString('data-hwe-lang-switch', $this->panel($html, 'payments'), 'Sin textos traducibles no hay conmutador.');
        $this->assertStringNotContainsString('data-hwe-lang-switch', $this->panel($html, 'email'));
        // Sin JS el conmutador no se ve y las variantes siguen ahí, pegadas a su campo.
        $this->assertMatchesRegularExpression('/data-hwe-lang-switch[^>]* hidden>/', $brand);
        $this->assertStringContainsString('name="hwe_config[brand][tagline_en]"', $brand);
    }

    public function testTheSwitchFollowsTheConfiguredLanguagesAndANormalisedSuffix(): void
    {
        Functions\when('get_option')->alias(static fn (string $key, mixed $default = false): mixed => $key === 'hwe_config'
            ? ['brand' => ['locale' => 'es-CO'], 'i18n' => ['locales' => 'en, pt-BR']]
            : $default);

        $brand = $this->panel($this->page(), 'brand');

        $this->assertStringContainsString('data-hwe-lang="es_co" aria-pressed="true">ES-CO</button>', $brand);
        $this->assertStringContainsString('data-hwe-lang="en" aria-pressed="false">EN</button>', $brand);
        $this->assertStringContainsString('data-hwe-lang="pt_br" aria-pressed="false">PT-BR</button>', $brand);
        $this->assertStringContainsString('name="hwe_config[brand][tagline_pt_br]"', $brand);
    }

    public function testAMonolingualStoreHasNoSwitchAndNoVariants(): void
    {
        Functions\when('get_option')->alias(static fn (string $key, mixed $default = false): mixed => $key === 'hwe_config'
            ? ['i18n' => ['locales' => '']]
            : $default);

        $html = $this->page();

        $this->assertStringNotContainsString('data-hwe-lang-switch', $html);
        $this->assertStringNotContainsString('data-hwe-locale=', $html);
        $this->assertStringContainsString('hwe_config[brand][tagline]', $html);
    }

    public function testActionFormsLiveOutsideTheMainFormAndNeverNest(): void
    {
        $html = $this->page();

        $mainStart = strpos($html, '<form id="hwe-config-form" method="post" action="https://tienda.example/wp-admin/admin.php?page=hwe-config"');
        $mainEnd = strpos($html, '</form>', $mainStart);
        $this->assertNotFalse($mainStart);
        $inside = substr($html, $mainStart + 5, $mainEnd - $mainStart - 5);
        $this->assertStringNotContainsString('<form', $inside, 'HTML prohíbe <form> anidados.');

        foreach (['hwe-smtp-form', 'hwe-backup-run-now-form', 'hwe-config-import-form'] as $id) {
            $this->assertSame(1, substr_count($html, '<form id="' . $id . '"'));
            $this->assertGreaterThan($mainEnd, strpos($html, '<form id="' . $id . '"'));
            $this->assertStringContainsString('form="' . $id . '"', $inside, "Sus controles viven dentro del panel y apuntan a #{$id}.");
        }
    }

    #[RequiresModules('banners')]
    public function testTheSmtpTestAndTheBackupActionsLiveInTheirTabs(): void
    {
        $html = $this->page();

        $email = $this->panel($html, 'email');
        $this->assertStringContainsString('Servidor de correo (SMTP)', $email);
        $this->assertStringContainsString('Probar entrega de email', $email);
        $this->assertStringContainsString('data-hwe-email-preview-modal', $html, 'La vista previa del correo sigue disponible junto a la prueba.');

        $backups = $this->panel($html, 'backups');
        $this->assertStringContainsString('Copia automática', $backups);
        $this->assertStringContainsString('Backup ahora', $backups);
        $this->assertStringContainsString('Exportar configuraci', $backups);

        $this->assertStringContainsString('Estado del módulo', $this->panel($html, 'banners'));
    }

    public function testPaymentCredentialsAreOneSectionWithAProviderBlockEach(): void
    {
        $payments = $this->panel($this->page(), 'payments');

        $this->assertStringContainsString('hwe-section hwe-section--provider', $payments);
        foreach (['avalpay', 'wompi', 'payu', 'bold'] as $provider) {
            $this->assertStringContainsString('data-provider="' . $provider . '"', $payments);
        }
    }

    public function testShippingAlwaysHasItsTabBecauseOfFreeShipping(): void
    {
        $shipping = $this->panel($this->page(), 'shipping');

        $this->assertStringContainsString('Envío gratis', $shipping);
        $this->assertStringContainsString('hwe_config[ecommerce][free_shipping][enabled]', $shipping);
    }

    private function panel(string $html, string $tab): string
    {
        $start = strpos($html, 'data-hwe-panel="' . $tab . '"');
        $this->assertNotFalse($start, "Existe el panel «{$tab}».");
        $end = strpos($html, '<section class="hwe-panel"', $start);
        return substr($html, $start, ($end === false ? strlen($html) : $end) - $start);
    }
}
