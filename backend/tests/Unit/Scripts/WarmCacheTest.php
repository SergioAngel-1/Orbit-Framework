<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * `warm-cache.sh`: calienta la caché ISR tras un despliegue, UNA URL cada vez, y
 * nunca hace fallar el despliegue por una ruta que no responde.
 *
 * Se EJECUTA con un `curl` falso que sirve el índice del sitemap, sus segmentos y las
 * páginas, y registra cada petición.
 */
final class WarmCacheTest extends ShellScriptTestCase
{
    private const INDEX = '<sitemapindex><sitemap><loc>https://t.example/sitemap/paginas.xml</loc></sitemap>'
        . '<sitemap><loc>https://t.example/sitemap/catalogo.xml</loc></sitemap></sitemapindex>';
    private const PAGINAS = '<urlset><url><loc>https://t.example/</loc></url>'
        . '<url><loc>https://t.example/blog</loc></url></urlset>';
    private const CATALOGO = '<urlset><url><loc>https://t.example/products/a</loc></url>'
        . '<url><loc>https://t.example/products/b</loc></url>'
        . '<url><loc>https://t.example/products/rota</loc></url></urlset>';

    protected function setUp(): void
    {
        parent::setUp();

        $this->write('sitemap.xml', self::INDEX);
        $this->write('paginas.xml', self::PAGINAS);
        $this->write('catalogo.xml', self::CATALOGO);

        // `curl -s -o /dev/null -w '%{http_code}' -m N URL` (calentar) o `curl -s -m N URL` (leer).
        $this->fakeBinary('curl', <<<SH
for last; do :; done
echo "GET \$last" >> "\$CALLS_LOG"
case "\$*" in *"%{http_code}"*) wants_code=1 ;; *) wants_code=0 ;; esac
case "\$last" in
  */sitemap.xml)            body="{$this->dir}/sitemap.xml"; code=200 ;;
  */sitemap/paginas.xml)    body="{$this->dir}/paginas.xml"; code=200 ;;
  */sitemap/catalogo.xml)   body="{$this->dir}/catalogo.xml"; code=200 ;;
  */products/rota)          body=""; code=500 ;;
  *)                        body=""; code=200 ;;
esac
if [ "\$wants_code" = 1 ]; then printf '%s' "\$code"; exit 0; fi
[ -n "\$body" ] && cat "\$body"
exit 0
SH);
    }

    /** @return list<string> URLs pedidas, en orden, sin las del propio sitemap. */
    private function warmed(): array
    {
        preg_match_all('/^GET (\S+)$/m', $this->calls(), $m);
        return array_values(array_filter(
            $m[1],
            static fn (string $url): bool => !str_contains($url, 'sitemap'),
        ));
    }

    public function testWarmsKeyRoutesFirstThenEverySitemapUrlInOrder(): void
    {
        // El orden se comprueba en secuencial: con `WARM_CONCURRENCY` > 1 (por defecto 3) `xargs -P`
        // lanza las peticiones en paralelo y el orden del registro del curl falso varía.
        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_DELAY' => '0',
            'WARM_CONCURRENCY' => '1',
        ]);

        $this->assertSame(0, $result['code']);
        $this->assertSame(
            [
                // Ruta clave por defecto: solo la portada. Las del starter (`/products`,
                // `/about`, `/contact`) daban 404 en una instancia sin ellas; el resto sale
                // del sitemap, que sí conoce las rutas reales.
                'https://t.example/',
                'https://t.example/',
                'https://t.example/blog',
                'https://t.example/products/a',
                'https://t.example/products/b',
                'https://t.example/products/rota',
            ],
            $this->warmed(),
        );
    }

    public function testWarmRoutesReplacesTheKeyRoutes(): void
    {
        $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_DELAY' => '0',
            'WARM_CONCURRENCY' => '1',
            'WARM_ROUTES' => '/tienda /quienes-somos',
            'WARM_MAX_URLS' => '1',
        ]);

        $this->assertSame(
            ['https://t.example/tienda', 'https://t.example/quienes-somos', 'https://t.example/'],
            $this->warmed(),
        );
    }

    public function testAnEmptyWarmRoutesKeepsTheDefault(): void
    {
        // El CD la pasa siempre (`vars.WARM_ROUTES`), vacía si el repo no la define.
        $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_DELAY' => '0',
            'WARM_ROUTES' => '',
            'WARM_MAX_URLS' => '0',
            'WARM_OFFSET' => '99',
        ]);

        $this->assertSame(['https://t.example/'], $this->warmed());
    }

    public function testAFailingRouteIsReportedButNeverFailsTheScript(): void
    {
        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], ['WARM_DELAY' => '0']);

        $this->assertSame(0, $result['code'], 'Calentar es best-effort: el veredicto lo da el smoke check.');
        $this->assertStringContainsString('FALLO 500', $result['stdout']);
        $this->assertStringContainsString('1 con error', $result['stdout']);
    }

    public function testOffsetAndMaxUrlsSelectASliceOfTheSitemap(): void
    {
        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_DELAY' => '0',
            'WARM_KEY_ROUTES' => '0',
            'WARM_OFFSET' => '2',
            'WARM_MAX_URLS' => '1',
        ]);

        $this->assertSame(0, $result['code']);
        $this->assertSame(['https://t.example/products/a'], $this->warmed());
    }

    public function testBaseUrlFallsBackToPublicDomainAndIgnoresATrailingSlash(): void
    {
        $this->sh($this->script('warm-cache.sh'), ['https://t.example/'], [
            'WARM_DELAY' => '0',
            'WARM_KEY_ROUTES' => '0',
            'WARM_MAX_URLS' => '1',
        ]);
        $this->assertContains('https://t.example/', $this->warmed());
        $this->assertStringNotContainsString('t.example//', $this->calls());

        @unlink($this->log);
        $this->sh($this->script('warm-cache.sh'), [], [
            'PUBLIC_DOMAIN' => 't.example',
            'WARM_DELAY' => '0',
            'WARM_KEY_ROUTES' => '0',
            'WARM_MAX_URLS' => '1',
        ]);
        $this->assertStringContainsString('GET https://t.example/sitemap.xml', $this->calls());
    }

    public function testAnUnreadableSitemapIsSkippedWithoutFailing(): void
    {
        $this->fakeBinary('curl', 'echo "GET $*" >> "$CALLS_LOG"; case "$*" in *"%{http_code}"*) printf 200 ;; esac; exit 0');

        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_DELAY' => '0',
            'WARM_KEY_ROUTES' => '0',
        ]);

        $this->assertSame(0, $result['code']);
        $this->assertStringContainsString('no se pudo leer', $result['stdout']);
    }

    // ── Revalidación firmada antes de calentar (v2.16.2) ───────────────────────
    // El build de la imagen se hace sin WordPress: las páginas prerenderizadas salen
    // vacías y Next las da por frescas durante su ventana de revalidación. Un GET no
    // las regenera; un `POST /api/revalidate` firmado con `{"tag":"*"}` sí.

    private const SECRET = 'secreto-de-prueba-que-no-debe-salir';

    /** curl falso que, además, registra los POST con sus argumentos. */
    private function fakeCurlWithPost(int $postCode = 200): void
    {
        $this->fakeBinary('curl', <<<SH
for last; do :; done
case "\$*" in
  *"-X POST"*)
    echo "POST \$last" >> "\$CALLS_LOG"
    printf '%s\n' "\$@" | sed 's/^/ARG /' >> "\$CALLS_LOG"
    printf '%s' "{$postCode}"; exit 0 ;;
esac
echo "GET \$last" >> "\$CALLS_LOG"
case "\$*" in *"%{http_code}"*) printf 200; exit 0 ;; esac
case "\$last" in
  */sitemap.xml)          cat "{$this->dir}/sitemap.xml" ;;
  */sitemap/paginas.xml)  cat "{$this->dir}/paginas.xml" ;;
  */sitemap/catalogo.xml) cat "{$this->dir}/catalogo.xml" ;;
esac
exit 0
SH);
    }

    /**
     * La firma interna esperada para el POST de revalidación, recalculada aquí (con la hora
     * que llevó la petición) con la receta de `hwe-bff-secret.php`.
     *
     * @param list<string> $args
     */
    private static function expectedSignature(array $args, string $body): string
    {
        $ts    = '';
        $nonce = '';
        foreach ($args as $arg) {
            if (preg_match('/^X-HWE-Timestamp: (\d+)$/', $arg, $m)) {
                $ts = $m[1];
            }
            if (preg_match('/^X-HWE-Nonce: ([0-9a-f]{32})$/', $arg, $m)) {
                $nonce = $m[1];
            }
        }
        self::assertNotSame('', $nonce, 'La revalidación lleva nonce.');
        self::assertNotSame('', $ts, 'La revalidación va firmada con hora.');
        self::assertLessThanOrEqual(300, abs(time() - (int) $ts));
        $canonical = implode("\n", [
            'HWE-HMAC-SHA256-V1', 'POST', '/api/revalidate', $ts, hash('sha256', $body),
            'x-hwe-access-user:', 'x-hwe-scope:', 'x-hwe-scope-isolation:', 'x-hwe-nonce:' . $nonce,
        ]);
        return 'X-HWE-Internal-Signature: v1=' . hash_hmac('sha256', $canonical, self::SECRET);
    }

    /** @return list<string> */
    private function args(): array
    {
        preg_match_all('/^ARG (.*)$/m', $this->calls(), $m);
        return $m[1];
    }

    public function testWithTheSecretItRevalidatesEveryTagSignedBeforeAnyGet(): void
    {
        $this->fakeCurlWithPost();

        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_CONCURRENCY' => '1',
            'WARM_REGEN_WAIT' => '0',
            'WARM_MAX_URLS' => '0',
            'WARM_OFFSET' => '99',
            'HWE_REVALIDATION_SECRET' => self::SECRET,
        ]);

        $this->assertSame(0, $result['code']);
        $lines = array_values(array_filter(explode("\n", $this->calls()), static fn ($l) => !str_starts_with($l, 'ARG ')));
        $this->assertSame('POST https://t.example/api/revalidate', $lines[0], 'La revalidación va antes que cualquier GET.');

        $body = '{"tag":"*"}';
        $args = $this->args();
        $this->assertContains($body, $args);
        $this->assertContains(self::expectedSignature($args, $body), $args);
        $this->assertContains('X-HWE-Content-SHA256: ' . hash('sha256', $body), $args);

        $this->assertStringNotContainsString(self::SECRET, $result['stdout'] . $result['stderr']);
        $this->assertStringNotContainsString(self::SECRET, implode("\n", $args), 'El secreto no viaja a curl.');
    }

    public function testAfterRevalidatingEachKeyRouteIsRequestedTwice(): void
    {
        $this->fakeCurlWithPost();

        $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_CONCURRENCY' => '1',
            'WARM_REGEN_WAIT' => '0',
            'WARM_ROUTES' => '/ /tienda',
            'WARM_MAX_URLS' => '1',
            'HWE_REVALIDATION_SECRET' => self::SECRET,
        ]);

        // La primera pasada sirve lo viejo y dispara la regeneración; la segunda comprueba.
        $this->assertSame(
            [
                'https://t.example/',
                'https://t.example/tienda',
                'https://t.example/',
                'https://t.example/tienda',
                'https://t.example/',
            ],
            $this->warmed(),
        );
    }

    public function testTheSecretCanComeFromAnEnvFileWithoutBeingPrinted(): void
    {
        $this->fakeCurlWithPost();
        $env = $this->write('.env.prod', "OTRA=1\nHWE_REVALIDATION_SECRET=\"" . self::SECRET . "\"\n");

        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_REGEN_WAIT' => '0',
            'WARM_MAX_URLS' => '0',
            'WARM_OFFSET' => '99',
            'WARM_ENV_FILE' => $env,
        ]);

        $this->assertContains(
            self::expectedSignature($this->args(), '{"tag":"*"}'),
            $this->args(),
            'Las comillas del .env se quitan antes de firmar.',
        );
        $this->assertStringNotContainsString(self::SECRET, $result['stdout'] . $result['stderr']);
    }

    public function testWithoutTheSecretItWarnsAndWarmsAsBefore(): void
    {
        $this->fakeCurlWithPost();

        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_CONCURRENCY' => '1',
            'WARM_MAX_URLS' => '0',
            'WARM_OFFSET' => '99',
        ]);

        $this->assertSame(0, $result['code']);
        $this->assertStringNotContainsString('POST', $this->calls());
        $this->assertStringContainsString('sin HWE_REVALIDATION_SECRET', $result['stdout']);
        $this->assertSame(['https://t.example/'], $this->warmed(), 'Sin revalidar, una sola pasada.');
    }

    public function testWarmRevalidateZeroSkipsTheRevalidation(): void
    {
        $this->fakeCurlWithPost();

        $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_MAX_URLS' => '0',
            'WARM_OFFSET' => '99',
            'WARM_REVALIDATE' => '0',
            'HWE_REVALIDATION_SECRET' => self::SECRET,
        ]);

        $this->assertStringNotContainsString('POST', $this->calls());
    }

    public function testARejectedRevalidationWarnsAndKeepsWarmingWithoutFailing(): void
    {
        $this->fakeCurlWithPost(401);

        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_CONCURRENCY' => '1',
            'WARM_MAX_URLS' => '0',
            'WARM_OFFSET' => '99',
            'HWE_REVALIDATION_SECRET' => self::SECRET,
        ]);

        $this->assertSame(0, $result['code']);
        $this->assertStringContainsString('401', $result['stdout']);
        $this->assertSame(['https://t.example/'], $this->warmed(), 'Sin revalidación, no hay segunda pasada.');
    }

    public function testAnEmptySitemapWarnsAndWarmsOnlyTheKeyRoutes(): void
    {
        // Con `seo.robots` en `noindex` el sitemap sale como un índice vacío.
        $this->write('sitemap.xml', '<?xml version="1.0"?><sitemapindex></sitemapindex>');
        $this->fakeCurlWithPost();

        $result = $this->sh($this->script('warm-cache.sh'), ['https://t.example'], [
            'WARM_ROUTES' => '/ /tienda',
            'WARM_CONCURRENCY' => '1',
        ]);

        $this->assertSame(0, $result['code']);
        $this->assertStringContainsString('no trae URLs', $result['stdout']);
        $this->assertSame(['https://t.example/', 'https://t.example/tienda'], $this->warmed());
    }
}
