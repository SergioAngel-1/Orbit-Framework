<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\InternalSignature;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Firma interna BFF ↔ WordPress (`mu-plugins/hwe-bff-secret.php`).
 *
 * Antes el BFF enviaba `HWE_REVALIDATION_SECRET` en claro en `X-HWE-Internal-Secret`: quien lo
 * viera una vez entraba para siempre, con cualquier cuerpo y cualquier ámbito. Ahora viaja una
 * HMAC sobre método, ruta, hora, cuerpo y cabeceras de confianza. Estos tests fallan contra el
 * código anterior (no existía ninguna de estas funciones) y fijan cada propiedad: sin firma,
 * caducada, alterada, con otro cuerpo, otra ruta u otro ámbito → rechazada.
 *
 * El vector fijo (`testGoldenVector…`) es el mismo que comprueba el test de Vitest
 * (`frontend/src/lib/security/internal-secret.test.ts`): PHP y TypeScript firman byte a byte igual.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class InternalSignatureTest extends TestCase
{
    private const KEY = 'clave-de-vector-0123456789';
    private const NOW = 1767225600;

    /** @var list<string> */
    private array $logged = [];

    /** Transients de pega (anti-repetición). @var array<string, mixed> */
    private array $transients = [];

    protected function setUp(): void
    {
        parent::setUp();
        define('HWE_REVALIDATION_SECRET', self::KEY);
        $_SERVER = [];
        $this->logged = [];
        Functions\stubs(['wp_unslash' => static fn ($value) => $value]);
        Functions\when('error_log')->alias(function (string $message): bool {
            $this->logged[] = $message;
            return true;
        });
        $this->transients = [];
        Functions\when('wp_using_ext_object_cache')->justReturn(false);
        Functions\when('get_transient')->alias(fn (string $key) => $this->transients[$key] ?? false);
        Functions\when('set_transient')->alias(function (string $key, $value, int $ttl): bool {
            $this->transients[$key] = $value;
            return true;
        });
        $this->loadOwnFile('mu-plugins/hwe-bff-secret.php');
    }

    protected function tearDown(): void
    {
        $_SERVER = [];
        parent::tearDown();
    }

    // ── Utilidades ──────────────────────────────────────────────────────────

    /**
     * Firma como lo hace el BFF (la misma receta, escrita aparte para no probar el código
     * con el propio código).
     *
     * @param array<string,string> $trust
     * @return array{ts: ?string, sha: string, sig: string}
     */
    private static function sign(string $method, string $path, string $body, ?int $ts, array $trust = [], ?string $nonce = null): array
    {
        $sha   = hash('sha256', $body);
        $lines = ['HWE-HMAC-SHA256-V1', $method, $path, null === $ts ? '-' : (string) $ts, $sha];
        foreach (['x-hwe-access-user', 'x-hwe-scope', 'x-hwe-scope-isolation'] as $name) {
            $lines[] = $name . ':' . ($trust[$name] ?? '');
        }
        if (null !== $nonce) {
            $lines[] = 'x-hwe-nonce:' . $nonce;
        }
        return [
            'ts'    => null === $ts ? null : (string) $ts,
            'sha'   => $sha,
            'sig'   => 'v1=' . hash_hmac('sha256', implode("\n", $lines), self::KEY),
            'nonce' => $nonce,
        ];
    }

    /** @param array<string,string> $trust */
    private static function req(string $method, string $path, string $body, array $signed, array $trust = []): array
    {
        return [
            'method'      => $method,
            'path'        => $path,
            'timestamp'   => $signed['ts'],
            'content_sha' => $signed['sha'],
            'signature'   => $signed['sig'],
            'body'        => $body,
            'trust'       => $trust,
        ];
    }

    /** Presenta una firma en $_SERVER, como la vería la puerta de `hwe-bff-only.php`. */
    private function serverRequest(string $method, string $uri, array $signed, array $trust = []): void
    {
        $_SERVER['REQUEST_METHOD'] = $method;
        $_SERVER['REQUEST_URI']    = $uri;
        $_SERVER['HTTP_X_HWE_CONTENT_SHA256']    = $signed['sha'];
        $_SERVER['HTTP_X_HWE_INTERNAL_SIGNATURE'] = $signed['sig'];
        if (null !== $signed['ts']) {
            $_SERVER['HTTP_X_HWE_TIMESTAMP'] = $signed['ts'];
        }
        if (null !== ($signed['nonce'] ?? null)) {
            $_SERVER['HTTP_X_HWE_NONCE'] = $signed['nonce'];
        }
        foreach ($trust as $name => $value) {
            $_SERVER['HTTP_' . strtoupper(str_replace('-', '_', $name))] = $value;
        }
    }

    private function restRequest(string $method, string $uri, string $body, array $signed): \WP_REST_Request
    {
        $_SERVER['REQUEST_METHOD'] = $method;
        $_SERVER['REQUEST_URI']    = $uri;
        $request = new \WP_REST_Request();
        $request->set_method($method);
        $request->set_body($body);
        $request->set_header('X-HWE-Content-SHA256', $signed['sha']);
        $request->set_header('X-HWE-Internal-Signature', $signed['sig']);
        if (null !== $signed['ts']) {
            $request->set_header('X-HWE-Timestamp', $signed['ts']);
        }
        if (null !== ($signed['nonce'] ?? null)) {
            $request->set_header('X-HWE-Nonce', $signed['nonce']);
        }
        return $request;
    }

    // ── El formato ──────────────────────────────────────────────────────────

    public function testGoldenVectorMatchesTheTypeScriptSigner(): void
    {
        $canonical = hwe_internal_canonical(
            'POST',
            '/graphql?lang=es',
            (string) self::NOW,
            '637eb1b4954871bd4ce503ac78cd49bb898e80275eaf922791da02aba5cbb121',
            ['x-hwe-access-user' => '7', 'x-hwe-scope' => 'tienda-b']
        );

        $this->assertSame(
            'b658019459b8038c4d9cf6e32cdec162ca9af64d1a42e68ca8ccf030699c004e',
            hash_hmac('sha256', $canonical, self::KEY)
        );
        $this->assertSame(
            '637eb1b4954871bd4ce503ac78cd49bb898e80275eaf922791da02aba5cbb121',
            hash('sha256', '{"query":"query { ok }"}')
        );
        // Con nonce (v2.20.1): una línea más al final.
        $this->assertSame(
            'd494e240e4eb52a15764ed45a25f6cad94a80b6f30560bb811b5563664f54d5c',
            hash_hmac('sha256', hwe_internal_canonical(
                'POST',
                '/graphql?lang=es',
                (string) self::NOW,
                '637eb1b4954871bd4ce503ac78cd49bb898e80275eaf922791da02aba5cbb121',
                ['x-hwe-access-user' => '7', 'x-hwe-scope' => 'tienda-b'],
                '00112233445566778899aabbccddeeff'
            ), self::KEY)
        );
    }

    public function testTheSecretNeverTravelsInWhatWordPressSends(): void
    {
        $headers = hwe_internal_signature_headers('POST', 'http://frontend:3000/api/revalidate?x=1', '{"tag":"menus"}', self::NOW);

        $this->assertSame(['X-HWE-Timestamp', 'X-HWE-Content-SHA256', 'X-HWE-Nonce', 'X-HWE-Internal-Signature'], array_keys($headers));
        $this->assertStringNotContainsString(self::KEY, implode("\n", $headers));
        $this->assertMatchesRegularExpression('/^[0-9a-f]{32}$/', $headers['X-HWE-Nonce']);
        $this->assertSame(
            self::sign('POST', '/api/revalidate?x=1', '{"tag":"menus"}', self::NOW, [], $headers['X-HWE-Nonce'])['sig'],
            $headers['X-HWE-Internal-Signature']
        );
        $this->assertNotSame(
            $headers['X-HWE-Internal-Signature'],
            hwe_internal_signature_headers('POST', 'http://frontend:3000/api/revalidate?x=1', '{"tag":"menus"}', self::NOW)['X-HWE-Internal-Signature'],
            'Dos llamadas iguales en el mismo segundo firman distinto.'
        );
    }

    // ── Comprobación pura ───────────────────────────────────────────────────

    public function testAValidTimedSignaturePasses(): void
    {
        $body = '{"query":"mutation { x }"}';
        $req  = self::req('POST', '/graphql', $body, self::sign('POST', '/graphql', $body, self::NOW));

        $this->assertSame('timed', hwe_internal_signature_check($req, self::NOW));
    }

    /** @return iterable<string, array{int}> */
    public static function skews(): iterable
    {
        yield 'justo en el límite hacia atrás' => [300];
        yield 'justo en el límite hacia delante' => [-300];
    }

    #[DataProvider('skews')]
    public function testTheToleranceIsFiveMinutesEachWay(int $skew): void
    {
        $req = self::req('GET', '/x', '', self::sign('GET', '/x', '', self::NOW - $skew));

        $this->assertSame('timed', hwe_internal_signature_check($req, self::NOW));
    }

    /** @return iterable<string, array{int}> */
    public static function expiredSkews(): iterable
    {
        yield 'caducada (5 min y 1 s)' => [301];
        yield 'del futuro (5 min y 1 s)' => [-301];
        yield 'de ayer' => [86400];
    }

    #[DataProvider('expiredSkews')]
    public function testAnExpiredSignatureIsRejected(int $skew): void
    {
        $req = self::req('GET', '/x', '', self::sign('GET', '/x', '', self::NOW - $skew));

        $this->assertSame('', hwe_internal_signature_check($req, self::NOW, $reason));
        $this->assertSame('expired', $reason);
    }

    /** @return iterable<string, array{array<string,mixed>, string}> Lo que cambia y el motivo esperado. */
    public static function tamperings(): iterable
    {
        yield 'sin firma' => [['signature' => null], 'malformed'];
        yield 'firma alterada' => [['signature' => 'v1=' . str_repeat('0', 64)], 'signature'];
        yield 'otro cuerpo, mismo resumen' => [['body' => '{"query":"mutation { borra }"}'], 'body'];
        yield 'otro cuerpo y su resumen' => [['body' => 'x', 'content_sha' => hash('sha256', 'x')], 'signature'];
        yield 'otro método' => [['method' => 'DELETE'], 'signature'];
        yield 'otra ruta' => [['path' => '/wp-json/hwe/v1/payments/credentials'], 'signature'];
        yield 'otra consulta' => [['path' => '/graphql?x=1'], 'signature'];
        yield 'otra hora' => [['timestamp' => (string) (self::NOW - 1)], 'signature'];
        yield 'sin hora (degradada a «sin hora»)' => [['timestamp' => null], 'signature'];
        yield 'otro ámbito' => [['trust' => ['x-hwe-scope' => 'tienda-b']], 'signature'];
        yield 'otro usuario de acceso' => [['trust' => ['x-hwe-access-user' => '1']], 'signature'];
        yield 'cuerpo multipart (no legible)' => [['body' => null], 'unreadable-body'];
        yield 'versión desconocida' => [['signature' => 'v2=' . str_repeat('a', 64)], 'malformed'];
    }

    #[DataProvider('tamperings')]
    public function testEveryAlterationIsRejected(array $change, string $expectedReason): void
    {
        $body = '{"query":"query { ok }"}';
        $req  = self::req('POST', '/graphql', $body, self::sign('POST', '/graphql', $body, self::NOW));
        $this->assertSame('timed', hwe_internal_signature_check($req, self::NOW), 'la petición base es válida');

        $this->assertSame('', hwe_internal_signature_check($change + $req, self::NOW, $reason));
        $this->assertSame($expectedReason, $reason);
    }

    public function testAnUntimedSignatureIsReportedAsSuch(): void
    {
        $req = self::req('GET', '/wp-json/hwe/v1/config', '', self::sign('GET', '/wp-json/hwe/v1/config', '', null));

        $this->assertSame('untimed', hwe_internal_signature_check($req, self::NOW));
        $this->assertSame(
            '7bc5f39c7e8f3d8dbdb58e2ad41966be946363087e7cf8c3c484479e0e83cbde',
            substr(self::sign('GET', '/wp-json/hwe/v1/config', '', null)['sig'], 3),
            'vector fijo «sin hora», el mismo que en Vitest'
        );
    }

    // ── La puerta ($_SERVER): GraphQL, Store API, rate-limit, ámbito ─────────

    public function testTheGatePassesATimedMutation(): void
    {
        $body = '{"query":"mutation { refresh }"}';
        $this->serverRequest('POST', '/graphql', self::sign('POST', '/graphql', $body, time()));

        $this->assertTrue(hwe_bff_only_has_valid_secret($body));
    }

    public function testTheGatePassesAnUntimedReadOnlyQuery(): void
    {
        $body = '{"query":"query Productos { products { nodes { id } } }"}';
        $this->serverRequest('POST', '/graphql', self::sign('POST', '/graphql', $body, null));

        $this->assertTrue(hwe_bff_only_has_valid_secret($body));
    }

    /** @return iterable<string, array{string, string, string}> */
    public static function untimedWrites(): iterable
    {
        yield 'mutación GraphQL' => ['POST', '/graphql', '{"query":"mutation { borra }"}'];
        yield 'mutación en mayúsculas' => ['POST', '/graphql', '{"query":"MUTATION X { borra }"}'];
        yield 'lote con una mutación' => ['POST', '/graphql', '[{"query":"query { a }"},{"query":"mutation { b }"}]'];
        yield 'consulta persistida (sin documento)' => ['POST', '/graphql', '{"queryId":"abc"}'];
        yield 'POST a la Store API' => ['POST', '/wp-json/wc/store/v1/checkout', '{}'];
        yield 'DELETE REST' => ['DELETE', '/wp-json/hwe/v1/auth/me', ''];
    }

    #[DataProvider('untimedWrites')]
    public function testTheGateRejectsAnUntimedWrite(string $method, string $uri, string $body): void
    {
        $this->serverRequest($method, $uri, self::sign($method, $uri, $body, null));

        $this->assertFalse(hwe_bff_only_has_valid_secret($body));
    }

    public function testTheGateRejectsAReplayedRequestWithAnotherScope(): void
    {
        $body = '{"query":"query { ok }"}';
        $this->serverRequest('POST', '/graphql', self::sign('POST', '/graphql', $body, time()), ['x-hwe-scope' => 'tienda-b']);

        $this->assertFalse(hwe_bff_only_has_valid_secret($body));
    }

    public function testTheGateRejectsAnExpiredSignatureAndExplainsTheClock(): void
    {
        $this->serverRequest('GET', '/wp-json/wc/store/v1/cart', self::sign('GET', '/wp-json/wc/store/v1/cart', '', time() - 3600));

        $this->assertFalse(hwe_bff_only_has_valid_secret(''));
        $this->assertStringContainsString('NTP', implode("\n", $this->logged));
    }

    public function testTheGateRejectsAChangedBody(): void
    {
        $this->serverRequest('POST', '/graphql', self::sign('POST', '/graphql', '{"query":"mutation { a }"}', time()));

        $this->assertFalse(hwe_bff_only_has_valid_secret('{"query":"mutation { b }"}'));
    }

    public function testTheGateStillAcceptsTheLegacySecretDuringTheTransitionAndWarns(): void
    {
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::KEY;

        $this->assertTrue(hwe_bff_only_has_valid_secret(''));
        $this->assertStringContainsString('v2.21.0', implode("\n", $this->logged));
    }

    public function testTheLegacySecretCanBeTurnedOffEarly(): void
    {
        define('HWE_INTERNAL_LEGACY_SECRET', false);
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::KEY;

        $this->assertFalse(hwe_bff_only_has_valid_secret(''));
    }

    /** @return iterable<string, array{string, bool}> */
    public static function legacyTexts(): iterable
    {
        // Lo que escribe Compose en wp-config.php: `'${HWE_INTERNAL_LEGACY_SECRET:-true}'`.
        yield 'true (por defecto)' => ['true', true];
        yield 'false' => ['false', false];
        yield 'FALSE con espacios' => [' FALSE ', false];
        yield '0' => ['0', false];
        yield 'off' => ['off', false];
        yield 'no' => ['no', false];
        yield 'yes' => ['yes', true];
        // Igual que el frontend: solo false/0/off/no apagan; otro texto no la apaga en silencio.
        yield 'otro texto' => ['quizá', true];
    }

    #[DataProvider('legacyTexts')]
    public function testTheLegacySwitchReadsTheTextComposeWrites(string $value, bool $accepted): void
    {
        define('HWE_INTERNAL_LEGACY_SECRET', $value);
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::KEY;

        $this->assertSame($accepted, hwe_bff_only_has_valid_secret(''));
    }

    public function testASignatureDoesNotFallBackToTheLegacySecret(): void
    {
        // Una firma inválida no se rescata con la cabecera antigua en la misma petición.
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET']    = self::KEY;
        $_SERVER['HTTP_X_HWE_INTERNAL_SIGNATURE'] = 'v1=' . str_repeat('0', 64);
        $_SERVER['HTTP_X_HWE_CONTENT_SHA256']     = hash('sha256', '');
        $_SERVER['HTTP_X_HWE_TIMESTAMP']          = (string) time();
        $_SERVER['REQUEST_METHOD']                = 'GET';
        $_SERVER['REQUEST_URI']                   = '/x';

        $this->assertFalse(hwe_bff_only_has_valid_secret(''));
    }

    // ── Rutas REST: hwe_has_internal_secret() ────────────────────────────────

    public function testRestTimedPostPasses(): void
    {
        $body = '{"user_id":7}';
        $uri  = '/wp-json/hwe/v1/access/check';

        $this->assertTrue(hwe_has_internal_secret($this->restRequest('POST', $uri, $body, self::sign('POST', $uri, $body, time()))));
    }

    public function testRestUntimedGetPassesUnlessTheRouteRequiresAFreshSignature(): void
    {
        $uri = '/wp-json/hwe/v1/payments/credentials';
        $request = $this->restRequest('GET', $uri, '', self::sign('GET', $uri, '', null));

        $this->assertTrue(hwe_has_internal_secret($request));
        $this->assertFalse(hwe_has_internal_secret($request, true));
    }

    public function testRestUntimedPostIsRejected(): void
    {
        $uri = '/wp-json/hwe/v1/contact';

        $this->assertFalse(hwe_has_internal_secret($this->restRequest('POST', $uri, '{}', self::sign('POST', $uri, '{}', null))));
    }

    public function testRestRejectsAnAlteredBody(): void
    {
        $uri = '/wp-json/hwe/v1/loyalty/transfer';
        $request = $this->restRequest('POST', $uri, '{"points":1}', self::sign('POST', $uri, '{"points":1}', time()));
        $request->set_body('{"points":100000}');

        $this->assertFalse(hwe_has_internal_secret($request));
    }

    /**
     * WordPress aplica `?_method=` y `X-HTTP-Method-Override` al `WP_REST_Request` después de
     * leer el transporte: una lectura firmada (GET, incluso sin hora) no puede convertirse en un
     * DELETE o un POST que la ruta ejecute como tal.
     */
    public function testRestRejectsAMethodOverrideOfASignedRead(): void
    {
        $uri     = '/wp-json/hwe/v1/loyalty/rules/3?_method=DELETE';
        $request = $this->restRequest('GET', $uri, '', self::sign('GET', $uri, '', null));
        $request->set_method('DELETE');

        $this->assertFalse(hwe_has_internal_secret($request));
        $this->assertStringContainsString('X-HTTP-Method-Override', implode("\n", $this->logged));
    }

    public function testRestRejectsAMethodOverrideHeaderOnATimedPost(): void
    {
        $uri     = '/wp-json/hwe/v1/loyalty/rules/3';
        $request = $this->restRequest('POST', $uri, '{}', self::sign('POST', $uri, '{}', time()));
        $request->set_method('DELETE'); // X-HTTP-Method-Override: DELETE

        $this->assertFalse(hwe_has_internal_secret($request));
    }

    public function testRestAcceptsTheSameMethodWrittenInAnotherCase(): void
    {
        $uri     = '/wp-json/hwe/v1/access/check';
        $request = $this->restRequest('POST', $uri, '{}', self::sign('POST', $uri, '{}', time()));
        $request->set_method('post');

        $this->assertTrue(hwe_has_internal_secret($request));
    }

    public function testTheGateRejectsAnUntimedReadWithTheIdentityOfACustomer(): void
    {
        $uri   = '/wp-json/wc/v3/products';
        $trust = ['x-hwe-access-user' => '7'];
        $this->serverRequest('GET', $uri, self::sign('GET', $uri, '', null, $trust), $trust);

        $this->assertFalse(hwe_bff_only_has_valid_secret(''));
        $this->assertStringContainsString('identidad de un cliente', implode("\n", $this->logged));
    }

    public function testTheGateRejectsAnUntimedQueryWithACustomerJwtButNotWithWooKeys(): void
    {
        $uri  = '/graphql';
        $body = '{"query":"{ ok }"}';
        $this->serverRequest('POST', $uri, self::sign('POST', $uri, $body, null));
        $_SERVER['HTTP_AUTHORIZATION'] = 'Bearer jwt-del-cliente';
        $this->assertFalse(hwe_bff_only_has_valid_secret($body));

        $_SERVER['HTTP_AUTHORIZATION'] = 'Basic Y2s6Y3M=';
        $this->assertTrue(hwe_bff_only_has_valid_secret($body));
    }

    public function testTheGateAcceptsATimedReadWithTheIdentityOfACustomer(): void
    {
        $uri   = '/wp-json/wc/v3/products';
        $trust = ['x-hwe-access-user' => '7'];
        $this->serverRequest('GET', $uri, self::sign('GET', $uri, '', time(), $trust), $trust);

        $this->assertTrue(hwe_bff_only_has_valid_secret(''));
    }

    public function testRestRejectsAnUntimedReadWithACustomerJwt(): void
    {
        $uri     = '/wp-json/hwe/v1/wishlist';
        $request = $this->restRequest('GET', $uri, '', self::sign('GET', $uri, '', null));
        $request->set_header('Authorization', 'Bearer jwt-del-cliente');

        $this->assertFalse(hwe_has_internal_secret($request));
    }

    // ── Anti-repetición de escrituras firmadas con hora ───────────────────

    /** Simula una petición PHP nueva (otra conexión). */
    private function newPhpRequest(): void
    {
        unset($GLOBALS['hwe_internal_claimed_signatures']);
        $_SERVER = [];
    }

    public function testTheGateAcceptsATimedWriteOnceAndRejectsItsReplay(): void
    {
        $uri    = '/graphql';
        $body   = '{"query":"mutation { checkout }"}';
        $signed = self::sign('POST', $uri, $body, time(), [], '00112233445566778899aabbccddeeff');

        $this->serverRequest('POST', $uri, $signed);
        $this->assertTrue(hwe_bff_only_has_valid_secret($body));
        $this->assertTrue(hwe_bff_only_has_valid_secret($body), 'En la misma petición (puerta, rate-limit, ámbito) vale.');

        $this->newPhpRequest();
        $this->serverRequest('POST', $uri, $signed);
        $this->assertFalse(hwe_bff_only_has_valid_secret($body), 'La misma firma en otra petición es una repetición.');
        $this->assertStringContainsString('repetida', implode("\n", $this->logged));

        $this->newPhpRequest();
        $this->serverRequest('POST', $uri, self::sign('POST', $uri, $body, time(), [], 'ffeeddccbbaa99887766554433221100'));
        $this->assertTrue(hwe_bff_only_has_valid_secret($body), 'Un reintento legítimo lleva otro nonce: otra firma.');
    }

    public function testTheReplayRegisterLivesAsLongAsTheSignatureIsValid(): void
    {
        $ttl = null;
        Functions\when('set_transient')->alias(function (string $key, $value, int $seconds) use (&$ttl): bool {
            $ttl = $seconds;
            $this->transients[$key] = $value;
            return true;
        });
        $uri  = '/wp-json/wc/store/v1/cart/add-item';
        $body = '{"id":5,"quantity":1}';
        $this->serverRequest('POST', $uri, self::sign('POST', $uri, $body, time(), [], '00112233445566778899aabbccddeeff'));

        $this->assertTrue(hwe_bff_only_has_valid_secret($body));
        $this->assertGreaterThanOrEqual(2 * HWE_INTERNAL_SIGNATURE_TOLERANCE, $ttl);
        $this->assertCount(1, $this->transients);
        $this->assertStringStartsWith('hwe_sig_', (string) array_key_first($this->transients));
    }

    public function testWithAPersistentObjectCacheTheRegisterIsAnAtomicAdd(): void
    {
        $cache = [];
        Functions\when('wp_using_ext_object_cache')->justReturn(true);
        Functions\when('wp_cache_add')->alias(function (string $key, $value, string $group, int $ttl) use (&$cache): bool {
            if (isset($cache[$group . ':' . $key])) {
                return false;
            }
            $cache[$group . ':' . $key] = $value;
            return true;
        });
        $uri    = '/wp-json/wc/store/v1/checkout';
        $body   = '{}';
        $signed = self::sign('POST', $uri, $body, time(), [], '00112233445566778899aabbccddeeff');

        $this->serverRequest('POST', $uri, $signed);
        $this->assertTrue(hwe_bff_only_has_valid_secret($body));
        $this->newPhpRequest();
        $this->serverRequest('POST', $uri, $signed);
        $this->assertFalse(hwe_bff_only_has_valid_secret($body));
        $this->assertSame([], $this->transients, 'Con caché de objetos no se escriben transients.');
    }

    public function testReadsAreNeverRegistered(): void
    {
        $query  = '{"query":"query { products { id } }"}';
        $timedQuery = self::sign('POST', '/graphql', $query, time());
        $untimedGet = self::sign('GET', '/wp-json/hwe/v1/config', '', null);
        $timedGet   = self::sign('GET', '/wp-json/hwe/v1/config', '', time());

        foreach ([1, 2] as $_) {
            $this->newPhpRequest();
            $this->serverRequest('POST', '/graphql', $timedQuery);
            $this->assertTrue(hwe_bff_only_has_valid_secret($query), 'Una consulta GraphQL con hora se puede repetir.');
            $this->newPhpRequest();
            $this->serverRequest('GET', '/wp-json/hwe/v1/config', $untimedGet);
            $this->assertTrue(hwe_bff_only_has_valid_secret(''));
            $this->newPhpRequest();
            $this->serverRequest('GET', '/wp-json/hwe/v1/config', $timedGet);
            $this->assertTrue(hwe_bff_only_has_valid_secret(''));
        }
        $this->assertSame([], $this->transients);
    }

    public function testRestRejectsAReplayedTimedWrite(): void
    {
        $uri    = '/wp-json/hwe/v1/loyalty/transfer';
        $body   = '{"points":10}';
        $signed = self::sign('POST', $uri, $body, time(), [], '00112233445566778899aabbccddeeff');

        $this->assertTrue(hwe_has_internal_secret($this->restRequest('POST', $uri, $body, $signed)));
        $this->assertTrue(hwe_has_internal_secret($this->restRequest('POST', $uri, $body, $signed)), 'Misma petición PHP.');
        $this->newPhpRequest();
        $this->assertFalse(hwe_has_internal_secret($this->restRequest('POST', $uri, $body, $signed)));
    }

    public function testANonceCannotBeStrippedOrChanged(): void
    {
        $uri    = '/graphql';
        $body   = '{"query":"mutation { a }"}';
        $signed = self::sign('POST', $uri, $body, time(), [], '00112233445566778899aabbccddeeff');

        $stripped = $signed;
        $stripped['nonce'] = null;
        $this->serverRequest('POST', $uri, $stripped);
        $this->assertFalse(hwe_bff_only_has_valid_secret($body));

        $this->newPhpRequest();
        $changed = $signed;
        $changed['nonce'] = 'ffeeddccbbaa99887766554433221100';
        $this->serverRequest('POST', $uri, $changed);
        $this->assertFalse(hwe_bff_only_has_valid_secret($body));

        $this->newPhpRequest();
        $bad = $signed;
        $bad['nonce'] = 'no-es-hex';
        $this->serverRequest('POST', $uri, $bad);
        $this->assertFalse(hwe_bff_only_has_valid_secret($body));
    }

    public function testRestRejectsAMissingSignature(): void
    {
        $_SERVER['REQUEST_METHOD'] = 'GET';
        $_SERVER['REQUEST_URI']    = '/wp-json/hwe/v1/config';

        $this->assertFalse(hwe_has_internal_secret(new \WP_REST_Request()));
    }

    public function testRestStillAcceptsTheLegacySecretDuringTheTransition(): void
    {
        $this->assertTrue(hwe_has_internal_secret(new \WP_REST_Request([], ['X-HWE-Internal-Secret' => self::KEY])));
        $this->assertFalse(hwe_has_internal_secret(new \WP_REST_Request([], ['X-HWE-Internal-Secret' => 'otro'])));
    }
}
