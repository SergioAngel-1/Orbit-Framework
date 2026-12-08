<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Email;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Correos por ámbito (tiendas por host): un correo de un pedido de una tienda sale con la
 * base de enlaces, la marca, los colores y el remitente que devuelven los filtros de la
 * instancia; sin ámbito (el principal), los de siempre y sin consultar los filtros.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class ScopedEmailTest extends TestCase
{
    protected function setUp(): void
    {
        define('HEADLESS_FRONTEND_URL', 'https://tienda.example');
        parent::setUp();
        $_SERVER = [];
        Functions\stubs([
            'esc_html' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_attr' => static fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES),
            'esc_url' => static fn ($v) => (string) $v,
            'home_url' => static fn ($path = '') => 'https://wp.example.test' . $path,
            'get_bloginfo' => static fn () => 'Tienda',
            'wp_unslash' => static fn ($v) => $v,
            '__' => static fn ($v) => $v,
        ]);
        Functions\when('get_option')->justReturn(['brand' => ['name' => 'Marca principal']]);
        Functions\when('error_log')->justReturn(true);
        $this->loadOwnFile('mu-plugins/hwe-scope-data.php');
        $this->loadOwnFile('mu-plugins/hwe-email-chrome.php');
    }

    private function storeFilters(): void
    {
        Filters\expectApplied('hwe_email_frontend_base')->andReturnUsing(
            static fn (string $base, string $scope) => 'https://' . $scope . '.tienda.example'
        );
        Filters\expectApplied('hwe_email_brand_name')->andReturn('Marca de la tienda');
        Filters\expectApplied('hwe_email_from_address')->andReturn('pedidos@tienda-norte.example');
        Filters\expectApplied('hwe_email_color')->andReturn('#123456');
    }

    private function order(string $scope): object
    {
        return new class ($scope) {
            public function __construct(private string $scope)
            {
            }

            public function get_meta(string $key, bool $single = true)
            {
                return '_hwe_scope' === $key ? $this->scope : '';
            }
        };
    }

    public function testWithoutScopeNothingChangesAndNoFilterRuns(): void
    {
        Filters\expectApplied('hwe_email_frontend_base')->never();
        Filters\expectApplied('hwe_email_brand_name')->never();
        $this->assertSame('https://tienda.example/account', hwe_email_frontend_url('/account'));
        $this->assertSame('Marca principal', hwe_email_brand_name());
    }

    public function testAStoreOrderEmailUsesItsBaseBrandAndColors(): void
    {
        $this->storeFilters();
        $seen = hwe_email_with_scope(
            hwe_scope_of_order($this->order('norte')),
            static fn () => [hwe_email_frontend_url('/account'), hwe_email_brand_name(), hwe_email_color('brand')]
        );
        $this->assertSame(['https://norte.tienda.example/account', 'Marca de la tienda', '#123456'], $seen);
        // Fuera del correo, vuelve el principal.
        $this->assertSame('https://tienda.example/account', hwe_email_frontend_url('/account'));
    }

    public function testTheSenderComesFromTheOrderOfTheEmail(): void
    {
        $this->storeFilters();
        $wcEmail = new \stdClass();
        $wcEmail->object = $this->order('norte');
        $this->assertSame('norte', hwe_email_scope_of($wcEmail));
        $this->assertSame(
            'pedidos@tienda-norte.example',
            hwe_email_scoped_value('hwe_email_from_address', 'info@tienda.example', hwe_email_scope_of($wcEmail))
        );
    }

    public function testAnEmptyFilterValueKeepsTheDefault(): void
    {
        Filters\expectApplied('hwe_email_brand_name')->andReturn('  ');
        $this->assertSame('Marca principal', hwe_email_with_scope('norte', static fn () => hwe_email_brand_name()));
    }
}
