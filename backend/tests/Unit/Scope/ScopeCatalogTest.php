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
        Functions\when('current_user_can')->justReturn(false);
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

    private function wpdb(): void
    {
        $GLOBALS['wpdb'] = new class {
            public string $posts = 'wp_posts';
            public string $postmeta = 'wp_postmeta';

            public function prepare(string $sql, ...$args): string
            {
                return vsprintf(str_replace('%s', "'%s'", $sql), $args);
            }
        };
    }

    /** Consulta con `get`/`set` como `WP_Query`. */
    private function wpQuery(array $vars): object
    {
        return $this->query($vars);
    }

    public function testWithoutScopedCatalogNothingChanges(): void
    {
        $this->inUse = false;
        $query = $this->wpQuery(['post_type' => 'product']);
        hwe_scope_catalog_posts($query);
        $this->assertArrayNotHasKey('hwe_scope_partition', $query->query_vars);
        $this->assertNull(hwe_scope_catalog_guard(null, null, $this->request('/wc/v3/products/20')));
    }

    public function testListingsArePartitionedByTheProductScopeAndVariationsInheritIt(): void
    {
        $this->wpdb();
        $this->bff('norte');
        $query = $this->wpQuery(['post_type' => ['product', 'product_variation'], 'meta_query' => ['relation' => 'OR', ['key' => 'a'], ['key' => 'b']]]);
        hwe_scope_catalog_posts($query);
        $this->assertSame('norte', $query->query_vars['hwe_scope_partition']);
        $clauses = hwe_scope_catalog_clauses(['join' => '', 'where' => ' AND 1=1'], $query);
        // La variación toma el ámbito de su padre: la condición no depende de su propia meta.
        $this->assertStringContainsString("CASE WHEN wp_posts.post_type = 'product_variation' THEN wp_posts.post_parent ELSE wp_posts.ID END", $clauses['join']);
        $this->assertStringEndsWith("AND hwe_scope_pm.meta_value = 'norte'", $clauses['where']);
        // La `relation => OR` de la consulta no toca la partición: va en las cláusulas SQL.
        $this->assertSame(['relation' => 'OR', ['key' => 'a'], ['key' => 'b']], $query->query_vars['meta_query']);

        $this->bff();
        $main = $this->wpQuery(['post_type' => 'product']);
        hwe_scope_catalog_posts($main);
        $this->assertStringEndsWith('AND hwe_scope_pm.meta_id IS NULL', hwe_scope_catalog_clauses(['join' => '', 'where' => ''], $main)['where']);
    }

    /** `$wpdb` que devuelve en `get_col` los ids de productos con ámbito (variación 21 incluida). */
    private function wpdbWithScopedIds(): void
    {
        $GLOBALS['wpdb'] = new class {
            public string $posts = 'wp_posts';
            public string $postmeta = 'wp_postmeta';

            public function prepare(string $sql, ...$args): string
            {
                return vsprintf(str_replace('%s', "'%s'", $sql), $args);
            }

            public function get_col(string $sql): array
            {
                if (str_contains($sql, "meta_value = 'norte'")) {
                    return ['20', '21'];
                }
                return str_contains($sql, "meta_value <> ''") ? ['20', '21', '30'] : [];
            }
        };
    }

    public function testGetPostsQueriesArePartitionedByIdsBecausePostsClausesDoesNotRun(): void
    {
        // `get_posts()` lleva `suppress_filters`: `posts_clauses` no corre (p. ej. el ámbito de
        // envío gratis o los slugs de landings), así que la partición va por ids.
        $this->wpdbWithScopedIds();
        $this->bff('norte');
        $store = $this->wpQuery(['post_type' => 'product', 'suppress_filters' => true]);
        hwe_scope_catalog_posts($store);
        $this->assertSame([20, 21], $store->query_vars['post__in']);
        $narrowed = $this->wpQuery(['post_type' => 'product', 'suppress_filters' => true, 'post__in' => [10, 20]]);
        hwe_scope_catalog_posts($narrowed);
        $this->assertSame([20], $narrowed->query_vars['post__in']);

        $this->bff();
        $main = $this->wpQuery(['post_type' => 'product', 'suppress_filters' => true, 'post__not_in' => [99]]);
        hwe_scope_catalog_posts($main);
        $this->assertSame([99, 20, 21, 30], $main->query_vars['post__not_in']);
        $this->assertArrayNotHasKey('post__in', $main->query_vars);
    }

    public function testIncludeInTheMainSiteDoesNotBringProductsOfAStore(): void
    {
        $this->wpdbWithScopedIds();
        $this->bff();
        $query = $this->wpQuery(['post_type' => 'product', 'suppress_filters' => true, 'post__in' => [10, 20]]);
        hwe_scope_catalog_posts($query);
        $this->assertSame([10], $query->query_vars['post__in']);
    }

    public function testWooFeaturedIdsQueryIsInternalAndNotPartitioned(): void
    {
        // `get_featured_product_ids()` alimenta el transitorio común `wc_featured_products`:
        // si se partiera, quedaría según el ámbito de quien lo pidió primero.
        $this->wpdbWithScopedIds();
        $this->bff('norte');
        $query = $this->wpQuery([
            'post_type' => ['product', 'product_variation'],
            'suppress_filters' => true,
            'fields' => 'id=>parent',
            'tax_query' => ['relation' => 'AND', ['taxonomy' => 'product_visibility', 'terms' => [7]]],
        ]);
        hwe_scope_mark_internal_queries($query);
        hwe_scope_catalog_posts($query);
        $this->assertTrue($query->query_vars['hwe_scope_unpartitioned']);
        $this->assertArrayNotHasKey('post__in', $query->query_vars);
    }

    public function testChildrenAndExplicitlyUnpartitionedQueriesAreNotPartitioned(): void
    {
        $this->bff('norte');
        // Hijos de un producto (`wc_product_children_*`, caché común de Woo): los decide el padre.
        $children = $this->wpQuery(['post_type' => 'product_variation', 'post_parent' => 20, 'suppress_filters' => true]);
        hwe_scope_catalog_posts($children);
        $this->assertArrayNotHasKey('hwe_scope_partition', $children->query_vars);
        $this->assertArrayNotHasKey('post__in', $children->query_vars);
        $internal = $this->wpQuery(['post_type' => 'product', 'suppress_filters' => true, 'hwe_scope_unpartitioned' => true]);
        hwe_scope_catalog_posts($internal);
        $this->assertArrayNotHasKey('post__in', $internal->query_vars);
        $posts = $this->wpQuery(['post_type' => 'post']);
        hwe_scope_catalog_posts($posts);
        $this->assertArrayNotHasKey('hwe_scope_partition', $posts->query_vars, 'las entradas del blog no se tocan');
    }

    public function testTheOptionIsReadBeforeCapabilities(): void
    {
        $this->inUse = false;
        $calls = 0;
        Functions\when('current_user_can')->alias(function () use (&$calls) {
            $calls++;
            return false;
        });
        $this->assertFalse(hwe_scope_catalog_active());
        $this->assertSame(0, $calls, 'sin catálogo con ámbito no se consultan capacidades');
    }

    public function testTheTermsOfAProductAreNotPartitionedSoTheSharedObjectCacheIsNotPoisoned(): void
    {
        // `get_the_terms()` → `wp_get_object_terms()` guarda los ids en la caché de objetos común
        // (`product_cat_relationships`, Redis): si se partiera, un ámbito envenenaría a otro.
        $this->bff('norte');
        $terms = $this->query(['taxonomy' => ['product_cat'], 'object_ids' => [20]]);
        hwe_scope_catalog_terms($terms);
        $this->assertArrayNotHasKey('meta_query', $terms->query_vars);
    }

    public function testAdministrationAndApiKeysSeeTheWholeCatalog(): void
    {
        Functions\when('current_user_can')->justReturn(true);
        $_SERVER = [];
        $this->assertFalse(hwe_scope_catalog_active(), 'claves de API o panel por REST, sin el BFF');
        $this->assertNull(hwe_scope_catalog_guard(null, null, $this->request('/wc/v3/products/20')));
        $this->bff();
        $this->assertTrue(hwe_scope_catalog_active(), 'el BFF se parte aunque sus claves gestionen productos');
    }

    public function testCategoryTagAndBrandListingsArePartitionedWithAnAndGroup(): void
    {
        $this->bff('norte');
        foreach (['product_cat', 'product_tag', 'product_brand'] as $taxonomy) {
            $terms = $this->query(['taxonomy' => [$taxonomy], 'meta_query' => ['relation' => 'OR', ['key' => 'x'], ['key' => 'y']]]);
            hwe_scope_catalog_terms($terms);
            $this->assertSame(
                ['relation' => 'AND', ['relation' => 'OR', ['key' => 'x'], ['key' => 'y']], ['key' => '_hwe_scope', 'value' => 'norte', 'compare' => '=']],
                $terms->query_vars['meta_query'],
                $taxonomy
            );
        }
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

    public function testTheGuardIgnoresTheCaseOfTheRoute(): void
    {
        $this->bff();
        foreach (['/wp/v2/Product/20', '/WC/Store/v1/Products/20', '/wp/v2/Product_cat/6'] as $route) {
            $this->assertInstanceOf(\WP_Error::class, hwe_scope_catalog_guard(null, null, $this->request($route)), $route);
        }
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

    public function testReviewsOfAnotherScopeAreDroppedEvenWithoutAccessRules(): void
    {
        $this->loadOwnFile('mu-plugins/hwe-access.php');
        $this->bff();
        $request = new class {
            public function get_route(): string
            {
                return '/wc/store/v1/products/reviews';
            }
        };
        $response = hwe_access_filter_collections(new \WP_REST_Response([['product_id' => 20], ['product_id' => 10]]), null, $request);
        $this->assertSame([['product_id' => 10]], $response->get_data());
    }
}
