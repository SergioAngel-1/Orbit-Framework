<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * `after-restore.sh`: tras restaurar en un servidor nuevo, los plugins del núcleo vuelven
 * a estar activos y la caché del frontend se revalida.
 *
 * La copia no guarda `wp-content/plugins`: `active_plugins` podía apuntar a carpetas con
 * sufijo aleatorio del servidor viejo, WooGraphQL quedaba apagado y el catálogo daba 500.
 * Se ejecuta con un `wp` falso que registra cada llamada.
 */
final class AfterRestoreTest extends ShellScriptTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        // `FAKE_NOT_INSTALLED`: plugins que `is-installed` da por ausentes.
        $this->fakeBinary('wp', <<<'SH'
echo "wp $*" >> "$CALLS_LOG"
case "$*" in
  *"plugin is-installed "*)
    for a; do last="$a"; done
    case " ${FAKE_NOT_INSTALLED:-} " in *" $last "*) exit 1 ;; esac
    exit 0 ;;
esac
exit 0
SH);
    }

    public function testItPrunesMissingPathsActivatesTheCorePluginsAndRevalidates(): void
    {
        $result = $this->sh($this->script('after-restore.sh'), [], ['WP' => 'wp']);

        $this->assertSame(0, $result['code'], $result['stderr'] . $result['stdout']);
        $calls = $this->calls();
        $this->assertStringContainsString('active_plugins', $calls, 'Limpia las rutas que no existen.');
        foreach (['wp-graphql', 'woocommerce', 'wp-graphql-woocommerce', 'wp-graphql-jwt-authentication'] as $plugin) {
            $this->assertMatchesRegularExpression('/^wp plugin activate ' . preg_quote($plugin, '/') . '$/m', $calls, $plugin);
        }
        $this->assertStringContainsString('Revalidation::trigger', $calls);
        $this->assertLessThan(strpos($calls, 'Revalidation::trigger'), strpos($calls, 'plugin activate'), 'Revalida con los plugins ya activos.');
    }

    public function testAMissingCorePluginFailsLoudly(): void
    {
        $result = $this->sh($this->script('after-restore.sh'), [], [
            'WP' => 'wp',
            'FAKE_NOT_INSTALLED' => 'wp-graphql-woocommerce',
        ]);

        $this->assertSame(1, $result['code']);
        $this->assertStringContainsString('wp-graphql-woocommerce', $result['stderr']);
        $this->assertStringContainsString('setup.sh', $result['stderr']);
        $this->assertStringNotContainsString('Revalidation::trigger', $this->calls());
    }

    public function testTheRequiredListCanBeChanged(): void
    {
        $this->sh($this->script('after-restore.sh'), [], ['WP' => 'wp', 'HWE_REQUIRED_PLUGINS' => 'solo-este']);

        $this->assertMatchesRegularExpression('/^wp plugin activate solo-este$/m', $this->calls());
        $this->assertStringNotContainsString('plugin activate woocommerce', $this->calls());
    }
}
