<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * `scripts/lib/internal-sign.sh`: la firma interna de los scripts de shell del núcleo
 * (warm-cache, verify-*). Tiene que dar, byte a byte, la misma firma que el BFF
 * (`internal-secret.ts`) y que WordPress (`hwe-bff-secret.php`): los dos vectores fijos son los
 * de `InternalSignatureTest` y `internal-secret.test.ts`.
 */
final class InternalSignShellTest extends ShellScriptTestCase
{
    private const KEY = 'clave-de-vector-0123456789';

    /**
     * Firma con el helper y devuelve «ts sha sig» (una línea) y el código de salida.
     *
     * @param array<string,string> $env
     * @return array{code:int, stdout:string, stderr:string}
     */
    private function signWith(string $method, string $url, string $body, string $key, array $env = []): array
    {
        $runner = $this->write('firmar.sh', <<<'SH'
. "$HELPER"
if hwe_sign "$1" "$2" "$3" "$4"; then
  printf '%s|%s|%s|%s' "$HWE_SIGN_TS" "$HWE_SIGN_SHA" "$HWE_SIGN_SIG" "$HWE_SIGN_NONCE"
else
  echo "sin firma"; exit 1
fi
SH);
        return $this->sh($runner, [$method, $url, $body, $key], ['HELPER' => $this->script('lib/internal-sign.sh')] + $env);
    }

    public function testGoldenVectorWithTimeAndTrustHeaders(): void
    {
        $result = $this->signWith('post', 'http://wp.interno:8080/graphql?lang=es', '{"query":"query { ok }"}', self::KEY, [
            'HWE_SIGN_NOW' => '1767225600',
            'HWE_SIGN_ACCESS_USER' => '7',
            'HWE_SIGN_SCOPE' => 'tienda-b',
            'HWE_SIGN_NONCE_FIXED' => '00112233445566778899aabbccddeeff',
        ]);

        $this->assertSame(0, $result['code'], $result['stdout'] . $result['stderr']);
        $this->assertSame(
            '1767225600|637eb1b4954871bd4ce503ac78cd49bb898e80275eaf922791da02aba5cbb121|'
            . 'v1=d494e240e4eb52a15764ed45a25f6cad94a80b6f30560bb811b5563664f54d5c|00112233445566778899aabbccddeeff',
            $result['stdout']
        );
    }

    public function testGoldenVectorUntimedWithAPathAndATrimmedKey(): void
    {
        $result = $this->signWith('GET', '/wp-json/hwe/v1/config', '', '  ' . self::KEY . " \n", ['HWE_SIGN_NOW' => '-']);

        $this->assertSame(
            '|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|'
            . 'v1=7bc5f39c7e8f3d8dbdb58e2ad41966be946363087e7cf8c3c484479e0e83cbde|',
            $result['stdout']
        );
    }

    public function testWordPressAcceptsWhatTheShellSigns(): void
    {
        $body   = '{"tag":"*"}';
        $result = $this->signWith('POST', 'https://t.example/api/revalidate', $body, self::KEY);
        [$ts, $sha, $sig, $nonce] = explode('|', $result['stdout']);

        $this->assertLessThanOrEqual(5, abs(time() - (int) $ts), 'Firma con la hora actual por defecto.');
        $this->assertMatchesRegularExpression('/^[0-9a-f]{32}$/', $nonce, 'Con hora, un nonce aleatorio.');
        $canonical = implode("\n", [
            'HWE-HMAC-SHA256-V1', 'POST', '/api/revalidate', $ts, hash('sha256', $body),
            'x-hwe-access-user:', 'x-hwe-scope:', 'x-hwe-scope-isolation:', 'x-hwe-nonce:' . $nonce,
        ]);
        $this->assertSame($sha, hash('sha256', $body));
        $this->assertSame('v1=' . hash_hmac('sha256', $canonical, self::KEY), $sig);
        $this->assertStringNotContainsString(self::KEY, $result['stdout'] . $result['stderr']);
    }

    public function testWithoutSecretItDoesNotSign(): void
    {
        $result = $this->signWith('GET', '/x', '', '   ');

        $this->assertSame(1, $result['code']);
    }

    public function testWithoutOpensslItDoesNotSign(): void
    {
        $result = $this->sh(
            $this->write('sin-openssl.sh', ". \"\$HELPER\"\nPATH=/nonexistent\nhwe_sign GET /x '' clave && echo firmado || echo 'sin firma'\n"),
            [],
            ['HELPER' => $this->script('lib/internal-sign.sh')]
        );

        $this->assertStringContainsString('sin firma', $result['stdout']);
    }
}
