<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `hwe-best-sellers.php` con tiendas por host: cada ámbito cuenta solo sus pedidos y solo sus
 * productos, con su propio transient; el principal conserva el suyo y, sin pedidos ni
 * productos con ámbito, el mismo resultado de siempre (las filas sin marca son del principal).
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class BestSellersScopeTest extends TestCase
{
    private const SECRET = 'secreto-interno-de-prueba-0123456789';

    /** @var array<string,mixed> */
    private array $transients = [];

    private object $wpdb;

    protected function setUp(): void
    {
        define('HWE_REVALIDATION_SECRET', self::SECRET);
        parent::setUp();
        $_SERVER = ['HTTP_X_HWE_INTERNAL_SECRET' => self::SECRET];
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        Functions\when('get_transient')->alias(fn (string $k) => $this->transients[$k] ?? false);
        Functions\when('set_transient')->alias(function (string $k, $v): bool {
            $this->transients[$k] = $v;
            return true;
        });
        $this->wpdb = new class {
            public string $prefix = 'wp_';
            public string $posts = 'wp_posts';
            public string $postmeta = 'wp_postmeta';
            public string $sql = '';
            /** @var list<mixed> */
            public array $params = [];

            public function prepare(string $sql, ...$params): string
            {
                $this->sql    = $sql;
                $this->params = $params;
                return $sql;
            }

            public function get_results(string $sql, $mode): array
            {
                return [['id' => 7, 'slug' => 'vela', 'qty' => '3']];
            }
        };
        $GLOBALS['wpdb'] = $this->wpdb;
        if (!defined('ARRAY_A')) {
            define('ARRAY_A', 'ARRAY_A');
        }
        if (!defined('HOUR_IN_SECONDS')) {
            define('HOUR_IN_SECONDS', 3600);
        }
        $this->loadOwnFile('mu-plugins/hwe-scope-data.php');
        $this->loadOwnFile('mu-plugins/hwe-best-sellers.php');
    }

    public function testTheMainScopeCountsOnlyUnmarkedOrdersAndProducts(): void
    {
        $ranking = hwe_best_sellers_ranking();
        $this->assertSame([['id' => 7, 'slug' => 'vela', 'qty' => 3]], $ranking);
        $this->assertStringContainsString('os.meta_value IS NULL AND ps.meta_value IS NULL', $this->wpdb->sql);
        $this->assertSame(['wc-processing', 'wc-completed'], $this->wpdb->params);
        $this->assertArrayHasKey('hwe_best_sellers_v2', $this->transients);
    }

    public function testAStoreCountsOnlyItsOrdersAndProductsWithItsOwnCache(): void
    {
        $_SERVER['HTTP_X_HWE_SCOPE'] = 'norte';
        hwe_best_sellers_ranking();
        $this->assertStringContainsString('os.meta_value = %s AND ps.meta_value = %s', $this->wpdb->sql);
        $this->assertSame(['wc-processing', 'wc-completed', 'norte', 'norte'], $this->wpdb->params);
        $this->assertArrayHasKey('hwe_best_sellers_v2_norte', $this->transients);
        $this->assertArrayNotHasKey('hwe_best_sellers_v2', $this->transients);
    }
}
