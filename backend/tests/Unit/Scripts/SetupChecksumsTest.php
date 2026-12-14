<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * `setup.sh` verifica el SHA-256 de lo que descarga de GitHub (cadena de suministro).
 *
 * Los chequeos existentes (JWT Auth y WooGraphQL) instalaban igualmente desde la URL
 * directa cuando el hash NO coincidía: un artefacto manipulado entraba por el mismo
 * camino y la verificación no servía de nada. Y wp-graphql-cors se instalaba sin
 * verificar. Ahora un hash distinto significa que NO se instala nada de esa descarga:
 * si el plugin es imprescindible (JWT) el script aborta; si es opcional (CORS,
 * WooGraphQL desde GitHub) avisa y sigue.
 *
 * Se ejecuta el script de verdad con `wp` y `curl` falsos. Los hashes esperados se
 * pueden sobrescribir por entorno (como las versiones) para simular una descarga válida.
 */
final class SetupChecksumsTest extends ShellScriptTestCase
{
    /** Zip legítimo: un plugin con los ficheros en la raíz, como el release de JWT. */
    private string $good = '';
    /** Zip manipulado: otro plugin (otro hash). */
    private string $bad = '';

    /** @var array<string, string> */
    private array $env;

    private function pluginZip(string $name, string $main): string
    {
        $path = $this->dir . '/' . $name;
        $zip = new \ZipArchive();
        $zip->open($path, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
        $zip->addFromString($main, "<?php\n/*\n * Plugin Name: Prueba\n */\n");
        $zip->close();
        return $path;
    }

    protected function setUp(): void
    {
        parent::setUp();

        $this->good = $this->pluginZip('good.zip', 'plugin.php');
        $this->bad = $this->pluginZip('bad.zip', 'evil.php');
        @mkdir($this->dir . '/plugins');

        $goodHash = hash_file('sha256', $this->good);
        $this->env = [
            'WP_ADMIN_PASSWORD' => 'x',
            'JWT_AUTH_SHA256' => $goodHash,
            'WOOGRAPHQL_SHA256' => $goodHash,
            'WPGRAPHQL_CORS_SHA256' => $goodHash,
            'HWE_PLUGINS_DIR' => $this->dir . '/plugins',
        ];

        // WordPress ya instalado y todo lo demás responde bien: el script llega hasta el final.
        $this->fakeBinary('wp', <<<'SH'
echo "wp $*" >> "$CALLS_LOG"
case "$*" in
  *"core is-installed"*) exit 0 ;;
  *"plugin install wp-graphql-woocommerce"*) [ "${FAKE_WOO_WPORG_FAILS:-}" = 1 ] && exit 1; exit 0 ;;
  *"wc webhook list"*) [ -n "${FAKE_WEBHOOKS:-}" ] && printf '%b\n' "$FAKE_WEBHOOKS"; exit 0 ;;
esac
exit 0
SH);
        // `curl -fsSL -o <archivo> <url>`: escribe el cuerpo que toque según la URL.
        $this->fakeBinary('curl', <<<'SH'
echo "curl $*" >> "$CALLS_LOG"
out=""; url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  *jwt-authentication*)  body="${FAKE_JWT_BODY:-}" ;;
  *wp-graphql-cors*)     body="${FAKE_CORS_BODY:-}" ;;
  *wp-graphql-woocommerce*) body="${FAKE_WOO_BODY:-}" ;;
  *) body="" ;;
esac
[ "${FAKE_CURL_FAILS:-}" = 1 ] && exit 22
if [ -n "$body" ]; then cp "$body" "$out"; else : > "$out"; fi
exit 0
SH);
    }

    /** @param array<string, string> $extra */
    private function runSetup(array $extra = []): array
    {
        return $this->sh($this->script('setup.sh'), [], $extra + $this->env + [
            'FAKE_JWT_BODY' => $this->good,
            'FAKE_CORS_BODY' => $this->good,
            'FAKE_WOO_BODY' => $this->good,
        ]);
    }

    /** Líneas de `wp plugin install …` con una URL de GitHub (instalación SIN verificar). */
    private function unverifiedGithubInstalls(): array
    {
        return array_values(array_filter(
            explode("\n", $this->calls()),
            static fn (string $l) => str_starts_with($l, 'wp ') && str_contains($l, 'plugin install') && str_contains($l, 'https://github.com')
        ));
    }

    private function installedFromLocalZip(string $name): bool
    {
        foreach (explode("\n", $this->calls()) as $line) {
            if (str_contains($line, 'plugin install') && str_contains($line, $name . '.zip') && !str_contains($line, 'https://')) {
                return true;
            }
        }
        return false;
    }

    // ── Camino feliz ──────────────────────────────────────────────────────────

    public function testWithValidChecksumsEveryDownloadIsInstalledFromTheVerifiedLocalFile(): void
    {
        $result = $this->runSetup(['FAKE_WOO_WPORG_FAILS' => '1']);

        $this->assertSame(0, $result['code'], $result['stderr']);
        $this->assertTrue($this->installedFromLocalZip('wp-graphql-jwt-authentication'), 'JWT desde el archivo verificado.');
        $this->assertTrue($this->installedFromLocalZip('wp-graphql-cors'), 'CORS desde el archivo verificado.');
        $this->assertTrue($this->installedFromLocalZip('wp-graphql-woocommerce'), 'WooGraphQL desde el archivo verificado.');
        $this->assertSame([], $this->unverifiedGithubInstalls(), 'Nada se instala directamente desde una URL.');
    }

    // ── JWT: imprescindible → aborta ──────────────────────────────────────────

    public function testAJwtChecksumMismatchAbortsAndInstallsNothingFromThatDownload(): void
    {
        $result = $this->runSetup(['FAKE_JWT_BODY' => $this->bad]);

        $this->assertSame(1, $result['code'], 'Aborta: sin JWT verificado no hay autenticación.');
        $this->assertStringContainsString('SHA256', $result['stderr']);
        $this->assertSame([], $this->unverifiedGithubInstalls(), 'No hay fallback a la URL directa.');
        $this->assertFalse($this->installedFromLocalZip('wp-graphql-jwt-authentication'));
    }

    public function testAFailedJwtDownloadAbortsToo(): void
    {
        $result = $this->runSetup(['FAKE_CURL_FAILS' => '1']);

        $this->assertNotSame(0, $result['code']);
        $this->assertSame([], $this->unverifiedGithubInstalls());
    }

    // ── CORS: opcional → avisa y sigue, sin instalar ──────────────────────────

    public function testACorsChecksumMismatchWarnsAndSkipsTheOptionalPluginWithoutInstallingIt(): void
    {
        $result = $this->runSetup(['FAKE_CORS_BODY' => $this->bad]);

        $this->assertSame(0, $result['code'], 'Es opcional: el resto de la instalación sigue.' . $result['stderr']);
        $this->assertStringContainsString('SHA256', $result['stderr']);
        $this->assertFalse($this->installedFromLocalZip('wp-graphql-cors'));
        $this->assertSame([], $this->unverifiedGithubInstalls());
        $this->assertTrue($this->installedFromLocalZip('wp-graphql-jwt-authentication'), 'Lo verificado sí se instala.');
    }

    // ── WooGraphQL desde GitHub (solo si wp.org no lo tiene) ──────────────────

    public function testAWooGraphqlChecksumMismatchSkipsItInsteadOfInstallingFromTheDirectUrl(): void
    {
        $result = $this->runSetup(['FAKE_WOO_WPORG_FAILS' => '1', 'FAKE_WOO_BODY' => $this->bad]);

        $this->assertSame(0, $result['code'], $result['stderr']);
        $this->assertSame([], $this->unverifiedGithubInstalls());
        $this->assertFalse($this->installedFromLocalZip('wp-graphql-woocommerce'));
        $this->assertStringContainsString('SHA256', $result['stderr']);
    }

    public function testWooGraphqlFromWpOrgNeedsNoGithubDownloadAtAll(): void
    {
        $this->runSetup();

        $this->assertStringNotContainsString('wp-graphql-woocommerce', implode("\n", array_filter(
            explode("\n", $this->calls()),
            static fn (string $l) => str_starts_with($l, 'curl ')
        )));
    }

    // ── Carpeta estable: plugins/<slug>/ ──────────────────────────────────────

    public function testTheInstalledZipHasASingleFolderNamedAfterTheSlug(): void
    {
        // El `wp` falso guarda una copia del zip que recibe para poder mirarlo.
        $this->fakeBinary('wp', <<<'SH'
echo "wp $*" >> "$CALLS_LOG"
case "$*" in
  *"core is-installed"*) exit 0 ;;
  *"plugin install /"*"/wp-graphql-jwt-authentication.zip"*)
    for a; do case "$a" in *.zip) cp "$a" "$CALLS_LOG.jwt.zip" ;; esac; done ;;
esac
exit 0
SH);

        $result = $this->runSetup();

        $this->assertSame(0, $result['code'], $result['stderr']);
        $zip = new \ZipArchive();
        $this->assertTrue($zip->open($this->log . '.jwt.zip'));
        $names = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $names[] = (string) $zip->getNameIndex($i);
        }
        $zip->close();
        sort($names);
        $this->assertSame(['wp-graphql-jwt-authentication/', 'wp-graphql-jwt-authentication/plugin.php'], $names);
    }

    public function testAnOldCopyWithARandomSuffixIsRetiredAfterTheNewInstall(): void
    {
        $this->write('plugins/jwt-AbC123/plugin.php', '<?php');

        $result = $this->runSetup();

        $this->assertSame(0, $result['code'], $result['stderr']);
        $calls = $this->calls();
        $deactivate = strpos($calls, 'wp --path=/var/www/html --allow-root plugin deactivate jwt-AbC123');
        $install = strpos($calls, 'wp-graphql-jwt-authentication.zip --activate');
        $delete = strpos($calls, 'wp --path=/var/www/html --allow-root plugin delete jwt-AbC123');
        $this->assertNotFalse($deactivate, $calls);
        $this->assertNotFalse($install);
        $this->assertNotFalse($delete);
        $this->assertLessThan($install, $deactivate, 'Dos copias activas a la vez darían un error fatal.');
        $this->assertGreaterThan($install, $delete, 'Solo se borra cuando la nueva está instalada.');
    }

    // ── Webhooks del catálogo ─────────────────────────────────────────────────

    public function testTheCatalogWebhooksCoverCreatedUpdatedAndDeleted(): void
    {
        // DEPLOYMENT.md pide los tres: sin `created` y `deleted`, un alta o una baja no
        // revalidaba el catálogo hasta la siguiente edición.
        $result = $this->runSetup(['WC_WEBHOOK_SECRET' => 'secreto-de-prueba']);

        $this->assertSame(0, $result['code'], $result['stderr']);
        foreach (['product.created', 'product.updated', 'product.deleted'] as $topic) {
            $this->assertMatchesRegularExpression(
                '/wc webhook create .*--topic=' . preg_quote($topic, '/') . ' --delivery_url=http:\/\/frontend:3000\/api\/revalidate /',
                $this->calls(),
                $topic
            );
        }
    }

    public function testRerunningSetupDoesNotDuplicateExistingWebhooks(): void
    {
        // UPGRADE pide volver a ejecutar setup.sh: un webhook que ya existe (mismo tema y
        // destino) no se vuelve a crear, o cada entrega llegaría dos veces.
        $result = $this->runSetup([
            'WC_WEBHOOK_SECRET' => 'secreto-de-prueba',
            'FAKE_WEBHOOKS' => "topic,delivery_url\n"
                . "order.created,http://frontend:3000/api/webhooks/woocommerce/order-created\n"
                . "product.updated,http://frontend:3000/api/revalidate",
        ]);

        $this->assertSame(0, $result['code'], $result['stderr']);
        $calls = $this->calls();
        $this->assertDoesNotMatchRegularExpression('/wc webhook create .*--topic=order\.created /', $calls);
        $this->assertDoesNotMatchRegularExpression('/wc webhook create .*--topic=product\.updated /', $calls);
        $this->assertMatchesRegularExpression('/wc webhook create .*--topic=order\.updated /', $calls);
        $this->assertMatchesRegularExpression('/wc webhook create .*--topic=product\.created /', $calls);
        $this->assertMatchesRegularExpression('/wc webhook create .*--topic=product\.deleted /', $calls);
    }

    // ── Los hashes fijados son los reales ─────────────────────────────────────

    public function testThePinnedChecksumsAreDeclaredInTheScript(): void
    {
        $script = (string) file_get_contents($this->script('setup.sh'));

        foreach (['JWT_AUTH_SHA256', 'WOOGRAPHQL_SHA256', 'WPGRAPHQL_CORS_SHA256'] as $name) {
            $this->assertMatchesRegularExpression('/^' . $name . '="\$\{' . $name . ':-[0-9a-f]{64}\}"$/m', $script, $name);
        }
    }
}
