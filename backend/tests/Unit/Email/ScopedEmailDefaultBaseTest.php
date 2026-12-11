<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Email;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Sin filtro de la instancia, el correo de un pedido de una tienda enlaza a su host
 * (`HWE_HOSTS`); el del principal, como siempre.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class ScopedEmailDefaultBaseTest extends TestCase
{
    protected function setUp(): void
    {
        define('HEADLESS_FRONTEND_URL', 'https://tienda.example');
        define('HWE_HOSTS', json_encode(['main' => ['tienda.example'], 'scopes' => ['norte' => ['hosts' => ['norte.tienda.example'], 'class' => 'store']]]));
        parent::setUp();
        $_SERVER = [];
        Functions\stubs([
            'esc_html' => static fn ($v) => (string) $v,
            'esc_attr' => static fn ($v) => (string) $v,
            'esc_url' => static fn ($v) => (string) $v,
            'home_url' => static fn ($path = '') => 'https://wp.example.test' . $path,
            'get_bloginfo' => static fn () => 'Tienda',
            'wp_unslash' => static fn ($v) => $v,
            'wp_parse_url' => static fn ($u, $p = -1) => parse_url($u, $p),
            '__' => static fn ($v) => $v,
        ]);
        Functions\when('get_option')->justReturn([]);
        Functions\when('error_log')->justReturn(true);
        $this->loadOwnFile('mu-plugins/hwe-access.php');
        $this->loadOwnFile('mu-plugins/hwe-email-chrome.php');
    }

    public function testAStoreEmailLinksToItsHostByDefault(): void
    {
        $this->assertSame(
            'https://norte.tienda.example/account',
            hwe_email_with_scope('norte', static fn () => hwe_email_frontend_url('/account'))
        );
        $this->assertSame('https://tienda.example/account', hwe_email_frontend_url('/account'));
    }
}
