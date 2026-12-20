<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Functions;
use HWE\ControlCenter\WebSync;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;

/**
 * `WebSync`: la cabecera del Control Center dice si la web tomó el último guardado.
 *
 * Sustituye al enlace «Ver API», que abría el JSON de `/hwe/v1/config`: enseñaba lo que tiene
 * WordPress, no lo que sirve la web, y con la caché de 5 minutos de esa respuesta podía enseñar
 * la config de antes justo después de guardar.
 */
final class WebSyncTest extends TestCase
{
    /** @var array<string, mixed> */
    private array $options = [];

    protected function setUp(): void
    {
        parent::setUp();
        Functions\stubs([
            '__' => static fn (string $v): string => $v,
            'esc_html__' => static fn (string $v): string => $v,
            'esc_html' => static fn (string $v): string => htmlspecialchars($v),
            'esc_attr' => static fn (string $v): string => htmlspecialchars($v),
            'esc_url' => static fn (string $v): string => $v,
            'admin_url' => static fn (string $p = ''): string => 'https://admin.example/wp-admin/' . $p,
            'rest_url' => static fn (string $p = ''): string => 'https://tienda.example/wp-json/' . $p,
            'add_query_arg' => static fn (string $k, string $v, string $url): string => $url . '?' . $k . '=' . $v,
            'wp_nonce_field' => static fn (): string => '<input type="hidden" name="_wpnonce" value="n">',
            'human_time_diff' => static fn (): string => '3 minutos',
        ]);
        Functions\when('get_option')->alias(fn (string $key, mixed $default = false): mixed => $this->options[$key] ?? $default);
        Functions\when('update_option')->alias(function (string $key, mixed $value): bool {
            $this->options[$key] = $value;
            return true;
        });
    }

    public function testWithoutAnySaveItSaysItIsUnchecked(): void
    {
        $this->assertNull(WebSync::last());

        $html = WebSync::render();

        $this->assertStringContainsString('data-state="unknown"', $html);
        $this->assertStringContainsString('Estado de la web sin comprobar', $html);
    }

    public function testAConfirmedSaveReadsAsUpToDate(): void
    {
        WebSync::record(['ok' => true, 'problem' => '', 'detail' => '']);

        $html = WebSync::render();

        $this->assertStringContainsString('data-state="ok"', $html);
        $this->assertStringContainsString('La web está al día', $html);
        $this->assertStringContainsString('Confirmó el último guardado hace 3 minutos.', $html);
    }

    public function testAFailedSaveSaysWhatToCheck(): void
    {
        WebSync::record(['ok' => false, 'problem' => 'signature', 'detail' => '401']);

        $html = WebSync::render();

        $this->assertStringContainsString('data-state="error"', $html);
        $this->assertStringContainsString('La web no confirmó el último cambio', $html);
        $this->assertStringContainsString('HWE_REVALIDATION_SECRET no es igual', $html);
    }

    public function testTheHeaderOffersARecheckAndTheJsonWithoutTheBrowserCache(): void
    {
        $html = WebSync::render();

        $this->assertStringContainsString('name="action" value="hwe_web_sync_check"', $html);
        $this->assertStringContainsString('name="_wpnonce"', $html);
        $this->assertMatchesRegularExpression('#href="https://tienda\.example/wp-json/hwe/v1/config\?_=\d+"#', $html);
    }

    public function testANetworkErrorIsEscaped(): void
    {
        WebSync::record(['ok' => false, 'problem' => 'unreachable', 'detail' => '<script>x</script>']);

        $this->assertStringNotContainsString('<script>', WebSync::render());
    }

    /** @return iterable<string, array{string, string, string}> */
    public static function problems(): iterable
    {
        yield 'sin secreto' => ['no-secret', '', 'Falta HWE_REVALIDATION_SECRET'];
        yield 'firma' => ['signature', '401', 'no es igual en WordPress y en el frontend'];
        yield 'inalcanzable' => ['unreachable', 'cURL error 7', 'HEADLESS_FRONTEND_INTERNAL_URL'];
        yield 'limitado' => ['http', '429', 'HTTP 429'];
        yield 'error' => ['http', '502', 'HTTP 502'];
    }

    #[DataProvider('problems')]
    public function testEachProblemHasAMessage(string $problem, string $detail, string $expected): void
    {
        $this->assertStringContainsString($expected, WebSync::message(['ok' => false, 'problem' => $problem, 'detail' => $detail]));
    }

    public function testAConfirmedSaveHasNoMessage(): void
    {
        $this->assertSame('', WebSync::message(['ok' => true, 'problem' => '', 'detail' => '']));
    }

    public function testACorruptOptionCountsAsUnchecked(): void
    {
        $this->options['hwe_cc_web_sync'] = 'basura';

        $this->assertNull(WebSync::last());
    }
}
