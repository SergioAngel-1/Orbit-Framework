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
    private static function sign(string $method, string $path, string $body, ?int $ts, array $trust = []): array
    {
        $sha   = hash('sha256', $body);
        $lines = ['HWE-HMAC-SHA256-V1', $method, $path, null === $ts ? '-' : (string) $ts, $sha];
        foreach (['x-hwe-access-user', 'x-hwe-scope', 'x-hwe-scope-isolation'] as $name) {
            $lines[] = $name . ':' . ($trust[$name] ?? '');
        }
        return [
            'ts'  => null === $ts ? null : (string) $ts,
            'sha' => $sha,
            'sig' => 'v1=' . hash_hmac('sha256', implode("\n", $lines), self::KEY),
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
    }

    public function testTheSecretNeverTravelsInWhatWordPressSends(): void
    {
        $headers = hwe_internal_signature_headers('POST', 'http://frontend:3000/api/revalidate?x=1', '{"tag":"menus"}', self::NOW);

        $this->assertSame(['X-HWE-Timestamp', 'X-HWE-Content-SHA256', 'X-HWE-Internal-Signature'], array_keys($headers));
        $this->assertStringNotContainsString(self::KEY, implode("\n", $headers));
        $this->assertSame(
            self::sign('POST', '/api/revalidate?x=1', '{"tag":"menus"}', self::NOW)['sig'],
            $headers['X-HWE-Internal-Signature']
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
