<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `mu-plugins/hwe-scope-catalog.php`: cada ámbito solo lista y lee sus productos y categorías.
 * Sin ningún producto con ámbito (`hwe_scope_catalog_in_use` apagada), nada cambia.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class ScopeCatalogTest extends TestCase
{
    private const SECRET = 'secreto-interno-de-prueba-0123456789';

    private bool $inUse = true;

    /** @var array<int,string> */
    private array $productScope = [10 => '', 20 => 'norte', 30 => 'sur'];

    /** @var array<int,string> */
    private array $termScope = [5 => '', 6 => 'norte'];

    protected function setUp(): void
    {
        define('HWE_REVALIDATION_SECRET', self::SECRET);
        define('REST_REQUEST', true);
        parent::setUp();
        $_SERVER = [];
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        Functions\when('is_admin')->justReturn(false);
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('get_option')->alias(fn (string $key, $default = false) => 'hwe_scope_catalog_in_use' === $key ? $this->inUse : $default);
        Functions\when('get_post_meta')->alias(fn (int $id, string $key) => '_hwe_scope' === $key ? ($this->productScope[$id] ?? '') : '');
        Functions\when('get_term_meta')->alias(fn (int $id, string $key) => '_hwe_scope' === $key ? ($this->termScope[$id] ?? '') : '');
        Functions\when('wp_get_post_parent_id')->alias(static fn (int $id) => 21 === $id ? 20 : 0);
        Functions\when('get_post_type')->alias(static fn (int $id) => 'product');
        $this->loadOwnFile('mu-plugins/hwe-scope-catalog.php');
    }

    private function bff(string $scope = ''): void
    {
        $_SERVER = ['HTTP_X_HWE_INTERNAL_SECRET' => self::SECRET];
        if ('' !== $scope) {
            $_SERVER['HTTP_X_HWE_SCOPE'] = $scope;
        }
    }

    private function query(array $vars): object
    {
        return new class ($vars) {
            public function __construct(public array $query_vars)
            {
            }

            public function get(string $key)
            {
                return $this->query_vars[$key] ?? '';
            }

            public function set(string $key, $value): void
            {
                $this->query_vars[$key] = $value;
            }
        };
    }

    private function request(string $route): object
    {
        return new class ($route) {
            public function __construct(private string $route)
            {
            }

            public function get_route(): string
            {
                return $this->route;
            }
        };
    }

    public function testWithoutScopedCatalogNothingChanges(): void
    {
        $this->inUse = false;
        $query = $this->query(['post_type' => 'product']);
        hwe_scope_catalog_posts($query);
        $this->assertArrayNotHasKey('meta_query', $query->query_vars);
        $this->assertNull(hwe_scope_catalog_guard(null, null, $this->request('/wc/v3/products/20')));
    }

    public function testListingsArePartitioned(): void
    {
        $this->bff();
        $main = $this->query(['post_type' => 'product', 'meta_query' => [['key' => 'x']]]);
        hwe_scope_catalog_posts($main);
        $this->assertSame([['key' => 'x'], ['key' => '_hwe_scope', 'compare' => 'NOT EXISTS']], $main->query_vars['meta_query']);

        $this->bff('norte');
        $store = $this->query(['post_type' => ['product', 'product_variation']]);
        hwe_scope_catalog_posts($store);
        $this->assertSame([['key' => '_hwe_scope', 'value' => 'norte', 'compare' => '=']], $store->query_vars['meta_query']);

        $posts = $this->query(['post_type' => 'post']);
        hwe_scope_catalog_posts($posts);
        $this->assertArrayNotHasKey('meta_query', $posts->query_vars, 'las entradas del blog no se tocan');
    }

    public function testCategoryListingsArePartitioned(): void
    {
        $this->bff('norte');
        $terms = $this->query(['taxonomy' => ['product_cat']]);
        hwe_scope_catalog_terms($terms);
        $this->assertSame([['key' => '_hwe_scope', 'value' => 'norte', 'compare' => '=']], $terms->query_vars['meta_query']);
    }

    public function testSingleReadsOfAnotherScopeAreNotFound(): void
    {
        $this->bff();
        foreach (['/wc/v3/products/20', '/wp/v2/product/30', '/wc/store/v1/products/20', '/wc/v3/products/20/variations/21'] as $route) {
            $this->assertInstanceOf(\WP_Error::class, hwe_scope_catalog_guard(null, null, $this->request($route)), $route);
        }
        $this->assertNull(hwe_scope_catalog_guard(null, null, $this->request('/wc/v3/products/10')));
        $this->assertInstanceOf(\WP_Error::class, hwe_scope_catalog_guard(null, null, $this->request('/wp/v2/product_cat/6')));

        $this->bff('norte');
        $this->assertNull(hwe_scope_catalog_guard(null, null, $this->request('/wc/v3/products/20')));
        $this->assertInstanceOf(\WP_Error::class, hwe_scope_catalog_guard(null, null, $this->request('/wc/v3/products/10')));
    }

    public function testAPublicRequestWithoutTheSecretIsAlwaysMain(): void
    {
        $_SERVER = ['HTTP_X_HWE_SCOPE' => 'norte'];
        $this->assertInstanceOf(\WP_Error::class, hwe_scope_catalog_guard(null, null, $this->request('/wp/v2/product/20')));
    }

    public function testGraphqlNodesOfAnotherScopeArePrivate(): void
    {
        $this->bff();
        $post = (object) ['ID' => 20, 'post_type' => 'product'];
        $this->assertTrue(hwe_scope_graphql_private(false, 'PostObject', $post));
        $this->assertFalse(hwe_scope_graphql_private(false, 'PostObject', (object) ['ID' => 10, 'post_type' => 'product']));
        $this->assertTrue(hwe_scope_graphql_private(false, 'Term', (object) ['term_id' => 6, 'taxonomy' => 'product_cat']));
        $this->assertFalse(hwe_scope_graphql_private(false, 'PostObject', (object) ['ID' => 20, 'post_type' => 'post']));
    }

    public function testCartRelatedAndIndexNow(): void
    {
        $this->bff();
        $product = new class {
            public function get_id(): int
            {
                return 20;
            }
        };
        $this->expectExceptionMessage('no está disponible en esta tienda');
        try {
            $this->assertSame([10], hwe_scope_related_products([10, 20, 30]));
            $this->assertFalse(hwe_scope_announceable(true, 20));
            $this->assertTrue(hwe_scope_announceable(true, 10));
        } finally {
            hwe_scope_validate_add_to_cart($product);
        }
    }
}
