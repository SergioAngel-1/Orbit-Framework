<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `hwe-access/uploads.php`: los medios de un producto con acceso de una tienda van a su carpeta
 * restringida, con nombre no adivinable, y su URL apunta al host de la tienda.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class RestrictedUploadsTest extends TestCase
{
    /** @var array<string,mixed> */
    private array $options = [];

    protected function setUp(): void
    {
        define('HWE_HOSTS', json_encode(['main' => ['tienda.example'], 'scopes' => ['sur' => ['hosts' => ['sur.tienda.example'], 'class' => 'closed']]]));
        parent::setUp();
        $_SERVER = [];
        $_REQUEST = [];
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        Functions\when('get_option')->alias(fn (string $k, $d = false) => $this->options[$k] ?? $d);
        Functions\when('get_post_type')->justReturn('product');
        Functions\when('get_post_meta')->alias(static fn (int $id, string $k) => match ([$id, $k]) {
            [20, '_hwe_scope'] => 'sur',
            [30, '_hwe_access'] => 'session',
            default => '',
        });
        Functions\when('get_term_meta')->justReturn('');
        Functions\when('wp_get_post_terms')->justReturn([]);
        Functions\when('wp_get_post_parent_id')->justReturn(0);
        Functions\when('sanitize_file_name')->returnArg();
        Functions\when('wp_parse_url')->alias(static fn ($u, $p) => parse_url($u, $p));
        $this->options['hwe_access_in_use'] = 1;
        $this->options['hwe_access_scopes'] = ['sur' => ['requirement' => 'grant']];
        $this->loadOwnFile('mu-plugins/hwe-scope-catalog.php');
        $this->loadOwnFile('mu-plugins/hwe-access.php');
    }

    private function uploads(): array
    {
        return ['path' => '/up/2026/12', 'url' => 'https://tienda.example/wp-content/uploads/2026/12', 'subdir' => '/2026/12', 'basedir' => '/up', 'baseurl' => 'https://tienda.example/wp-content/uploads'];
    }

    public function testAStoreProductWithAccessUploadsToItsRestrictedFolder(): void
    {
        $_REQUEST['post_id'] = 20;
        $dir = hwe_access_upload_dir($this->uploads());
        $this->assertSame('/hwe-restricted/sur/2026/12', $dir['subdir']);
        $this->assertSame('/up/hwe-restricted/sur/2026/12', $dir['path']);

        $file = hwe_access_upload_name(['name' => 'foto.jpg']);
        $this->assertMatchesRegularExpression('/^foto-[0-9a-f]{16}\.jpg$/', $file['name']);
    }

    public function testOtherUploadsAreUntouched(): void
    {
        $_REQUEST['post_id'] = 10;
        $this->assertSame($this->uploads(), hwe_access_upload_dir($this->uploads()));
        $_REQUEST['post_id'] = 30; // del principal, con acceso: límite de la v1
        $this->assertSame($this->uploads(), hwe_access_upload_dir($this->uploads()));
        $this->assertSame(['name' => 'foto.jpg'], hwe_access_upload_name(['name' => 'foto.jpg']));
    }

    public function testTheRestrictedUrlPointsToTheStoreHost(): void
    {
        $this->assertSame(
            'https://sur.tienda.example/wp-content/uploads/hwe-restricted/sur/2026/12/foto-ab.jpg',
            hwe_access_attachment_url('https://tienda.example/wp-content/uploads/hwe-restricted/sur/2026/12/foto-ab.jpg')
        );
        $this->assertSame(
            'https://tienda.example/wp-content/uploads/2026/12/vela.jpg',
            hwe_access_attachment_url('https://tienda.example/wp-content/uploads/2026/12/vela.jpg')
        );
    }
}
