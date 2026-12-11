<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `mu-plugins/hwe-access.php`: acceso por concesión con visibilidad OCULTA.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class AccessTest extends TestCase
{
    private const SECRET = 'secreto-interno-de-prueba-0123456789';

    /** @var array<string,mixed> */
    private array $options = [];

    /** @var array<int,array<string,string>> */
    private array $postMeta = [];

    /** @var array<int,array<string,string>> */
    private array $termMeta = [];

    /** @var array<int,list<int>> */
    private array $productTerms = [];

    private int $user = 0;

    private object $db;

    protected function setUp(): void
    {
        define('HWE_REVALIDATION_SECRET', self::SECRET);
        define('REST_REQUEST', true);
        define('ARRAY_A', 'ARRAY_A');
        define('OBJECT', 'OBJECT');
        parent::setUp();
        $_SERVER = [];
        $this->db = new class {
            public string $prefix = 'wp_';
            public string $postmeta = 'wp_postmeta';
            public string $termmeta = 'wp_termmeta';
            public string $comments = 'wp_comments';
            public string $term_relationships = 'wp_term_relationships';
            public string $term_taxonomy = 'wp_term_taxonomy';
            /** @var list<int> */
            public array $candidates = [];
            public array $termCandidates = [];
            public array $attachmentCandidates = [];
            public array $log = [];
            public string $terms = 'wp_terms';
            /** @var array<string,int> slug de product_cat → term_id (sin filtros) */
            public array $catSlugs = [];

            public function get_var(string $sql)
            {
                return $this->catSlugs[$this->args[0] ?? ''] ?? null;
            }

            public function insert(string $table, array $data): int
            {
                $this->log[] = ['table' => $table] + $data;
                return 1;
            }
            /** @var array<int,list<int>> término → productos */
            public array $termObjects = [];
            public string $posts = 'wp_posts';
            /** @var array<string,array<string,mixed>> */
            public array $rows = [];
            /** @var list<mixed> */
            private array $args = [];
            private int $next = 1;

            public function prepare(string $sql, ...$args): string
            {
                $this->args = $args;
                return $sql;
            }

            public function get_charset_collate(): string
            {
                return '';
            }

            public function get_row(string $sql, $mode)
            {
                return $this->rows[$this->args[0] . '|' . $this->args[1]] ?? null;
            }

            public function query(string $sql): int
            {
                [$user, $scope, $status, $data, $reason, $by, $now] = $this->args;
                $key = $user . '|' . $scope;
                $this->rows[$key] = [
                    'id' => $this->rows[$key]['id'] ?? $this->next++,
                    'user_id' => $user, 'scope' => $scope, 'status' => $status, 'data' => $data,
                    'reason' => $reason, 'decided_by' => $by,
                    'created_at' => $this->rows[$key]['created_at'] ?? $now, 'updated_at' => $now,
                ];
                return 1;
            }

            public function get_col(string $sql): array
            {
                if (preg_match('/tt\.term_id IN \(([\d,]+)\)/', $sql, $m)) {
                    $ids = [];
                    foreach (explode(',', $m[1]) as $term) {
                        $ids = array_merge($ids, $this->termObjects[(int) $term] ?? []);
                    }
                    return array_merge($this->candidates, $ids);
                }
                if (str_contains($sql, '_wp_attached_file') || str_contains($sql, "post_type = 'attachment'")) {
                    return $this->attachmentCandidates;
                }
                return str_contains($sql, 'termmeta WHERE') ? $this->termCandidates : $this->candidates;
            }

            public function get_results(string $sql, $mode): array
            {
                if (str_contains($sql, 'grant_log')) {
                    return array_values(array_filter($this->log, fn ($r) => (int) $r['user_id'] === (int) ($this->args[0] ?? 0)
                        && (! isset($this->args[1]) || $r['scope'] === $this->args[1])));
                }
                return array_values(array_filter($this->rows, fn ($r) => (int) $r['user_id'] === (int) ($this->args[0] ?? 0)));
            }

            public function delete(string $table, array $where): void
            {
                foreach ($this->rows as $k => $r) {
                    if ((int) $r['user_id'] === (int) $where['user_id']) {
                        unset($this->rows[$k]);
                    }
                }
            }
        };
        $GLOBALS['wpdb'] = $this->db;
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        Functions\when('is_admin')->justReturn(false);
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('get_option')->alias(fn (string $k, $d = false) => $this->options[$k] ?? $d);
        Functions\when('update_option')->alias(function (string $k, $v): bool {
            $this->options[$k] = $v;
            return true;
        });
        Functions\when('get_post_meta')->alias(fn (int $id, string $k) => $this->postMeta[$id][$k] ?? '');
        Functions\when('get_term_meta')->alias(fn (int $id, string $k) => $this->termMeta[$id][$k] ?? '');
        Functions\when('wp_get_post_terms')->alias(fn (int $id) => $this->productTerms[$id] ?? []);
        Functions\when('get_ancestors')->justReturn([]);
        Functions\when('wp_get_post_parent_id')->justReturn(0);
        Functions\when('get_post_type')->justReturn('product');
        Functions\when('get_current_user_id')->alias(fn () => $this->user);
        Functions\when('wp_json_encode')->alias(static fn ($v) => json_encode($v));
        $this->options['hwe_access_db_version'] = '2';
        $this->options['hwe_access_in_use'] = 1;
        $this->options['hwe_scope_catalog_in_use'] = 1;
        // Tienda «sur»: registro aprobado (concesión), manual, con fecha y declaración.
        $this->options['hwe_access_scopes'] = ['sur' => ['requirement' => 'grant', 'approval' => 'manual', 'fields' => ['birthdate', 'declaration']]];
        $this->postMeta = [
            10 => [],                              // principal, público
            20 => ['_hwe_scope' => 'sur'],         // de la tienda con acceso
            30 => ['_hwe_access' => 'session'],    // principal, con sesión
        ];
        $this->loadOwnFile('mu-plugins/hwe-scope-catalog.php');
        $this->loadOwnFile('mu-plugins/hwe-access.php');
    }

    private function bff(string $scope = ''): void
    {
        $_SERVER = ['HTTP_X_HWE_INTERNAL_SECRET' => self::SECRET];
        if ('' !== $scope) {
            $_SERVER['HTTP_X_HWE_SCOPE'] = $scope;
        }
    }

    private function grant(int $user, string $scope, string $status): void
    {
        $this->db->rows[$user . '|' . $scope] = ['id' => 1, 'user_id' => $user, 'scope' => $scope, 'status' => $status, 'data' => '{}', 'reason' => 'x', 'created_at' => 'a', 'updated_at' => 'b'];
        hwe_access_forget_cache();
    }

    public function testRequirementsAndWhoCanSee(): void
    {
        $this->bff('sur');
        $this->assertSame('grant', hwe_access_product_requirement(20));
        $this->assertSame('session', hwe_access_product_requirement(30));
        $this->assertSame('', hwe_access_product_requirement(10));

        $this->assertFalse(hwe_access_can_view_product(20, 0), 'sin sesión, oculto');
        $this->assertFalse(hwe_access_can_view_product(20, 7), 'con sesión y sin concesión, oculto');
        $this->grant(7, 'sur', 'pending');
        $this->assertFalse(hwe_access_can_view_product(20, 7), 'pendiente no basta');
        $this->grant(7, 'sur', 'approved');
        $this->assertTrue(hwe_access_can_view_product(20, 7));
        $this->grant(7, 'sur', 'revoked');
        $this->assertFalse(hwe_access_can_view_product(20, 7), 'revocada, otra vez oculto');

        $this->assertFalse(hwe_access_can_view_product(30, 0));
        $this->assertTrue(hwe_access_can_view_product(30, 7));
    }

    public function testACategoryRequirementIsInherited(): void
    {
        $this->productTerms[10] = [5];
        $this->termMeta[5] = ['_hwe_access' => 'session'];
        $this->assertSame('session', hwe_access_product_requirement(10));
    }

    public function testWithoutAnyRequirementNothingIsFiltered(): void
    {
        $this->options['hwe_access_in_use'] = 0;
        $this->assertTrue(hwe_access_can_view_product(20, 0));
        $this->assertSame([], hwe_access_hidden_product_ids());
    }

    public function testListingsExcludeWhatTheVisitorCannotSee(): void
    {
        $this->bff('sur');
        $this->db->candidates = [20, 30];
        $query = new class (['post_type' => 'product']) {
            public function __construct(public array $query_vars)
            {
            }

            public function get(string $k)
            {
                return $this->query_vars[$k] ?? '';
            }

            public function set(string $k, $v): void
            {
                $this->query_vars[$k] = $v;
            }
        };
        hwe_access_filter_posts($query);
        $this->assertSame([20, 30], $query->query_vars['post__not_in']);

        $this->user = 7;
        $this->grant(7, 'sur', 'approved');
        unset($GLOBALS['hwe_access_hidden']);
        $query->query_vars = ['post_type' => 'product'];
        hwe_access_filter_posts($query);
        $this->assertArrayNotHasKey('post__not_in', $query->query_vars, 'con concesión y sesión, se ve todo');
    }

    private function postsQuery(array $vars): object
    {
        return new class ($vars) {
            public function __construct(public array $query_vars)
            {
            }

            public function get(string $k)
            {
                return $this->query_vars[$k] ?? '';
            }

            public function set(string $k, $v): void
            {
                $this->query_vars[$k] = $v;
            }
        };
    }

    public function testGetPostsListingsAlsoHideWhatTheVisitorCannotSee(): void
    {
        // `get_posts()` (suppress_filters) también: `post__not_in` no depende de filtros.
        $this->bff('sur');
        $this->db->candidates = [20, 30];
        $query = $this->postsQuery(['post_type' => 'product', 'suppress_filters' => true]);
        hwe_access_filter_posts($query);
        $this->assertSame([20, 30], $query->query_vars['post__not_in']);
        $children = $this->postsQuery(['post_type' => 'product_variation', 'post_parent' => 20, 'suppress_filters' => true]);
        hwe_access_filter_posts($children);
        $this->assertArrayNotHasKey('post__not_in', $children->query_vars, 'los hijos los decide el padre');
    }

    public function testAccessReadsTheOptionBeforeCapabilities(): void
    {
        $this->options['hwe_access_in_use'] = 0;
        $calls = 0;
        Functions\when('current_user_can')->alias(function () use (&$calls) {
            $calls++;
            return false;
        });
        $this->assertFalse(hwe_access_active());
        $this->assertSame(0, $calls);
    }

    public function testTheTermsOfAProductAreNotFilteredByAccess(): void
    {
        $this->bff('sur');
        $this->termMeta[5] = ['_hwe_access' => 'grant'];
        $this->db->termCandidates = [5];
        $listing = $this->postsQuery([]);
        $listing->query_vars = ['taxonomy' => ['product_cat']];
        hwe_access_filter_terms($listing);
        $this->assertSame([5], $listing->query_vars['exclude'], 'los listados de categorías, sí');
        $query = $this->postsQuery([]);
        $query->query_vars = ['taxonomy' => ['product_cat'], 'object_ids' => [10]];
        hwe_access_filter_terms($query);
        $this->assertArrayNotHasKey('exclude', $query->query_vars, 'caché de relaciones común: sin filtrar');
    }

    public function testAFutureBirthdateIsInvalid(): void
    {
        $config = ['requirement' => 'grant', 'approval' => 'manual', 'fields' => ['birthdate']];
        $this->assertSame(['ok' => false, 'error' => 'access_birthdate_invalid'], hwe_access_validate_request($config, ['birthdate' => '2100-01-01']));
    }

    public function testARevokedOrRejectedGrantIsNeverReapprovedAutomatically(): void
    {
        $this->options['hwe_access_scopes'] = ['sur' => ['requirement' => 'grant', 'approval' => 'auto', 'fields' => []]];
        foreach (['revoked', 'rejected'] as $status) {
            $this->grant(7, 'sur', $status);
            $result = hwe_access_request(7, 'sur', []);
            $this->assertTrue($result['ok']);
            $this->assertSame('pending', $this->db->rows['7|sur']['status'], $status . ': vuelve a revisión manual');
        }
        unset($this->db->rows['8|sur']);
        hwe_access_request(8, 'sur', []);
        $this->assertSame('approved', $this->db->rows['8|sur']['status'], 'la primera solicitud sí se aprueba sola');
    }

    public function testMembershipsReadsOnlyWhatTheMemberCanSee(): void
    {
        $this->bff('sur');
        $this->assertFalse(hwe_access_memberships_visible(true, 20, 7), 'sin concesión, oculto');
        $this->grant(7, 'sur', 'approved');
        $this->assertTrue(hwe_access_memberships_visible(true, 20, 7));
        $this->bff();
        $this->assertFalse(hwe_access_memberships_visible(true, 20, 7), 'desde el principal, de otra tienda');
        $this->assertTrue(hwe_access_memberships_visible(true, 10, 0));
        $this->assertFalse(hwe_access_memberships_visible(false, 10, 0), 'solo quita');
    }

    private function restRequest(string $route, array $params = []): object
    {
        return new class ($route, $params) {
            public function __construct(private string $route, private array $params)
            {
            }

            public function get_route(): string
            {
                return $this->route;
            }

            public function get_param(string $key)
            {
                return $this->params[$key] ?? null;
            }
        };
    }

    public function testRestrictedMediaIsFilteredInTheQueryNotInTheResponse(): void
    {
        // `wp/v2/media?_fields=source_url` quita el `id` de la respuesta: el filtro va en la consulta.
        $this->postMeta[90] = ['_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-abc.jpg'];
        $this->postMeta[91] = ['_wp_attached_file' => '2026/12/publica.jpg'];
        $this->db->attachmentCandidates = [90, 91];
        $this->bff();
        $query = $this->postsQuery(['post_type' => 'attachment']);
        hwe_access_filter_attachments($query);
        $this->assertSame([90], $query->query_vars['post__not_in']);
        $include = $this->postsQuery(['post_type' => 'attachment', 'post__in' => [90, 91]]);
        hwe_access_filter_attachments($include);
        $this->assertSame([91], $include->query_vars['post__in'], 'include no anula la ocultación');

        $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $this->restRequest('/wp/v2/media/90')));
        $this->assertNull(hwe_access_guard(null, null, $this->restRequest('/wp/v2/media/91')));
    }

    public function testTheTermsOfAHiddenProductAreNotFoundWithoutTouchingTermQueries(): void
    {
        // `wp/v2/product_cat?post=<id>`: el principal no ve el producto 20 (de «sur»), así que
        // tampoco sus categorías. Se responde antes de la consulta: la caché común no se toca.
        $this->bff();
        foreach (['product_cat', 'product_tag', 'product_brand'] as $taxonomy) {
            $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $this->restRequest('/wp/v2/' . $taxonomy, ['post' => '20'])), $taxonomy);
        }
        $this->assertNull(hwe_access_guard(null, null, $this->restRequest('/wp/v2/product_cat', ['post' => '10'])));
        $this->assertNull(hwe_access_guard(null, null, $this->restRequest('/wp/v2/product_cat')));
        // Con solo el catálogo por ámbito (sin requisitos de acceso), igual.
        $this->options['hwe_access_in_use'] = 0;
        $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $this->restRequest('/wp/v2/product_cat', ['post' => '20'])));
    }

    public function testIncludeDoesNotOverrideTheHiding(): void
    {
        // WP_Query ignora post__not_in con post__in (y WP_Term_Query, exclude con include).
        $this->bff('sur');
        $this->db->candidates = [20, 30];
        $query = $this->postsQuery(['post_type' => 'product', 'post__in' => [20, 10]]);
        hwe_access_filter_posts($query);
        $this->assertSame([10], $query->query_vars['post__in']);
        $only = $this->postsQuery(['post_type' => 'product', 'post__in' => [20]]);
        hwe_access_filter_posts($only);
        $this->assertSame([0], $only->query_vars['post__in'], 'nada que ver: ningún resultado');

        $this->termMeta[5] = ['_hwe_access' => 'grant'];
        $this->db->termCandidates = [5];
        unset($GLOBALS['hwe_access_term_tree']); // caché por petición: los datos cambian a mitad del test
        $terms = $this->postsQuery([]);
        $terms->query_vars = ['taxonomy' => ['product_cat'], 'include' => [5, 6]];
        hwe_access_filter_terms($terms);
        $this->assertSame([6], $terms->query_vars['include']);
    }

    public function testASubcategoryOfARestrictedCategoryIsHiddenWithItsProducts(): void
    {
        // Categoría 5 (exige concesión) → hija 6 → producto 10 solo en la hija.
        $this->termMeta[5] = ['_hwe_access' => 'grant'];
        $this->db->termCandidates = [5];
        $this->db->termObjects = [6 => [10]];
        $this->productTerms[10] = [6];
        Functions\when('get_ancestors')->alias(static fn (int $id) => 6 === $id ? [5] : []);
        Functions\when('get_term_children')->alias(static fn (int $id) => 5 === $id ? [6] : []);
        $this->bff();
        $this->assertContains(10, hwe_access_hidden_product_ids(), 'el producto de la hija sale de los listados');
        $this->assertFalse(hwe_access_can_view_term(6), 'la hija hereda el requisito');
        $this->assertEqualsCanonicalizing([5, 6], hwe_access_hidden_term_ids());
    }

    public function testEveryDecisionIsKeptInAHistoryWithAuthorAndDate(): void
    {
        hwe_access_request(7, 'sur', ['birthdate' => '1990-01-01', 'declaration' => true]);
        $this->assertSame('access_decider_required', hwe_access_decide(7, 'sur', 'approved', '', 0)['error'], 'sin autor no se decide');
        $this->assertTrue(hwe_access_decide(7, 'sur', 'approved', 'Documento visto', 3)['ok']);
        $this->assertTrue(hwe_access_decide(7, 'sur', 'revoked', 'Fin del convenio', 4)['ok']);
        $rows = array_values(array_filter($this->db->log, static fn ($r) => 'wp_hwe_access_grant_log' === $r['table']));
        $this->assertSame(
            [['pending', 0, ''], ['approved', 3, 'Documento visto'], ['revoked', 4, 'Fin del convenio']],
            array_map(static fn ($r) => [$r['status'], $r['decided_by'], $r['reason']], $rows),
            'la solicitud y cada decisión quedan en el historial, sin sobrescribirse'
        );
        foreach ($rows as $row) {
            $this->assertSame(7, $row['user_id']);
            $this->assertSame('sur', $row['scope']);
            $this->assertNotEmpty($row['created_at']);
        }
    }

    public function testFeedsLeaveOutVariationsAndWhatIsRestrictedByCategory(): void
    {
        // El feed se genera a veces por cron (sin petición): no depende de hwe_access_active().
        $this->termMeta[5] = ['_hwe_access' => 'grant'];
        $this->db->termCandidates = [5];
        $this->db->termObjects = [6 => [10]];
        $this->db->candidates = [20, 30];
        $this->productTerms[10] = [6];
        Functions\when('get_ancestors')->alias(static fn (int $id) => 6 === $id ? [5] : []);
        Functions\when('get_term_children')->alias(static fn (int $id) => 5 === $id ? [6] : []);
        Functions\when('wp_doing_cron')->justReturn(true);
        $args = hwe_access_feed_args(['post_type' => ['product', 'product_variation'], 'post__in' => [10, 40]]);
        $this->assertEqualsCanonicalizing([10, 20, 30], $args['post__not_in']);
        $this->assertEqualsCanonicalizing([10, 20, 30], $args['post_parent__not_in'], 'sus variaciones tampoco');
        $this->assertSame([40], $args['post__in']);
    }

    public function testAReadWithTheWooApiKeysIsTheAnonymousView(): void
    {
        // El BFF lee `wc/v3` (p. ej. `?include=` de la lista de deseos) con las claves de Woo: el
        // usuario de WordPress es el dueño de las claves, no el visitante.
        $this->bff('');
        $this->user = 1;
        $_SERVER['PHP_AUTH_USER'] = 'ck_0123456789abcdef';
        $this->assertFalse(hwe_access_can_view_product(30), 'exige sesión: con las claves, oculto');
        unset($_SERVER['PHP_AUTH_USER']);
        $this->assertTrue(hwe_access_can_view_product(30), 'con la sesión del cliente (JWT), visible');
    }

    public function testThePanelSavesTheRequirementOfAProductAndOfACategory(): void
    {
        $saved = [];
        Functions\when('wp_verify_nonce')->justReturn(true);
        Functions\when('sanitize_text_field')->returnArg();
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('update_post_meta')->alias(function (int $id, string $k, $v) use (&$saved) {
            $saved[] = ['post', $id, $k, $v];
            return true;
        });
        Functions\when('delete_post_meta')->alias(function (int $id, string $k) use (&$saved) {
            $saved[] = ['post-delete', $id, $k];
            return true;
        });
        Functions\when('update_term_meta')->alias(function (int $id, string $k, $v) use (&$saved) {
            $saved[] = ['term', $id, $k, $v];
            return true;
        });
        Functions\when('delete_term_meta')->justReturn(true);

        $_POST = ['hwe_access_nonce' => 'n', 'hwe_access' => 'grant'];
        hwe_access_product_save(10);
        $_POST = ['hwe_access_nonce' => 'n', 'hwe_access' => 'cualquiera'];
        hwe_access_product_save(11);
        $_POST = ['hwe_access_nonce' => 'n', 'hwe_access' => ''];
        hwe_access_product_save(12);
        $_POST = ['hwe_access_term_nonce' => 'n', 'hwe_access' => 'session'];
        hwe_access_term_save(5);
        $_POST = [];

        $this->assertSame(
            [['post', 10, '_hwe_access', 'grant'], ['post-delete', 12, '_hwe_access'], ['term', 5, '_hwe_access', 'session']],
            $saved,
            'un valor desconocido no se guarda; vacío lo quita'
        );
    }

    public function testGuardsAndCollectionsIgnoreTheCaseOfTheRoute(): void
    {
        $this->postMeta[90] = ['_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-abc.jpg'];
        $this->bff();
        foreach ([['/wp/v2/Media/90', []], ['/wp/v2/Product_cat', ['post' => '20']], ['/wp/v2/Product/30', []]] as [$route, $params]) {
            $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $this->restRequest($route, $params)), $route);
        }
        $response = hwe_access_filter_collections(
            new \WP_REST_Response(['items' => [['id' => 30], ['id' => 10]]]),
            null,
            $this->restRequest('/HWE/v1/Best-Sellers')
        );
        $this->assertSame([['id' => 10]], $response->get_data()['items']);
    }

    public function testAskingTwiceAfterARevocationNeverApprovesAutomatically(): void
    {
        $this->options['hwe_access_scopes'] = ['sur' => ['requirement' => 'grant', 'approval' => 'auto', 'fields' => []]];
        hwe_access_request(7, 'sur', []);
        $this->assertSame('approved', $this->db->rows['7|sur']['status']);
        hwe_access_decide(7, 'sur', 'revoked', 'Incumplió', 1);
        hwe_access_request(7, 'sur', []);
        $this->assertSame('pending', $this->db->rows['7|sur']['status']);
        hwe_access_request(7, 'sur', []);
        $this->assertSame('pending', $this->db->rows['7|sur']['status'], 'pedir otra vez no la aprueba: el historial manda');
    }

    public function testWithTheWooKeysTheBffCanNameTheCustomerOnlyWithTheSecret(): void
    {
        $this->bff('sur');
        $this->user = 1;
        $this->grant(7, 'sur', 'approved');
        $_SERVER['PHP_AUTH_USER'] = 'ck_0123456789abcdef';
        $_SERVER['HTTP_X_HWE_ACCESS_USER'] = '7';
        $this->assertSame(7, hwe_access_current_user());
        $this->assertTrue(hwe_access_can_view_product(20), 'el cliente con concesión ve su lista de deseos');
        unset($_SERVER['HTTP_X_HWE_INTERNAL_SECRET']);
        unset($GLOBALS['hwe_access_hidden']);
        $this->assertSame(0, hwe_access_current_user(), 'sin el secreto, la cabecera no vale');
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::SECRET;
        $_SERVER['HTTP_X_HWE_ACCESS_USER'] = '7abc';
        $this->assertSame(0, hwe_access_current_user(), 'solo un id');
    }

    public function testABannerToAHiddenCategoryIsDroppedEvenThoughGetTermByIsFiltered(): void
    {
        // `get_term_by` pasa por los filtros de términos: una categoría oculta da false.
        $this->termMeta[5] = ['_hwe_access' => 'grant'];
        $this->db->catSlugs = ['restringida' => 5];
        Functions\when('get_term_by')->justReturn(false);
        Functions\when('wp_parse_url')->alias(static fn ($u, $c) => parse_url($u, $c));
        Functions\when('sanitize_title')->returnArg();
        Functions\when('get_page_by_path')->justReturn(null);
        $this->bff();
        $this->assertTrue(hwe_access_link_hidden('/categories/restringida'));
        $this->assertFalse(hwe_access_link_hidden('/categories/no-existe'));
    }

    public function testTheTermTreeDoesNotRecurseWhenTheHierarchyCacheIsMissing(): void
    {
        // Sin la opción `product_cat_children`, get_term_children() consulta todos los términos,
        // lo que vuelve a pasar por el filtro de términos y por este árbol.
        $this->db->termCandidates = [5];
        $depth = 0;
        Functions\when('get_term_children')->alias(function (int $id) use (&$depth) {
            if (++$depth > 3) {
                throw new \RuntimeException('recursión');
            }
            $q = $this->postsQuery([]);
            $q->query_vars = ['taxonomy' => ['product_cat'], 'get' => 'all', 'fields' => 'id=>parent'];
            hwe_access_filter_terms($q);
            return [6];
        });
        $this->bff();
        $this->assertEqualsCanonicalizing([5, 6], hwe_access_restricted_term_tree());
    }

    public function testThePanelShowsTheHistoryOfARequest(): void
    {
        Functions\when('esc_html')->returnArg();
        Functions\when('get_userdata')->alias(static fn (int $id) => 3 === $id ? (object) ['display_name' => 'Equipo'] : false);
        $this->db->log = [
            ['table' => 'wp_hwe_access_grant_log', 'id' => 1, 'user_id' => 7, 'scope' => 'sur', 'status' => 'pending', 'reason' => '', 'decided_by' => 0, 'created_at' => '2026-12-01 10:00:00'],
            ['table' => 'wp_hwe_access_grant_log', 'id' => 2, 'user_id' => 7, 'scope' => 'sur', 'status' => 'revoked', 'reason' => 'Incumplió', 'decided_by' => 3, 'created_at' => '2026-12-02 11:00:00'],
        ];
        $html = hwe_access_admin_history_html(7, 'sur');
        $this->assertStringContainsString('2026-12-01 10:00:00', $html);
        $this->assertStringContainsString('revoked', $html);
        $this->assertStringContainsString('Incumplió', $html);
        $this->assertStringContainsString('Equipo', $html);
        $this->assertLessThan(strpos($html, 'revoked'), strpos($html, 'pending'), 'en orden');
    }

    public function testATrailingNewlineInTheRouteDoesNotSkipTheFilters(): void
    {
        // WordPress empareja `@^…$@i` y `$` admite un salto de línea final (`?rest_route=…%0A`).
        $this->bff();
        $response = hwe_access_filter_collections(
            new \WP_REST_Response(['items' => [['id' => 30], ['id' => 10]]]),
            null,
            $this->restRequest("/hwe/v1/best-sellers\n")
        );
        $this->assertSame([['id' => 10]], $response->get_data()['items']);
        $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $this->restRequest("/wp/v2/product/30\n")));
    }

    /** Consulta de comentarios con `query_vars` como `WP_Comment_Query`. */
    private function commentQuery(array $vars): object
    {
        return new class ($vars) {
            public function __construct(public array $query_vars)
            {
            }
        };
    }

    public function testReviewsAreFilteredInTheCommentQueryNotInTheResponse(): void
    {
        // `wp/v2/comments?type=review` (y `?post=`, `_fields`): partición por el ámbito del
        // producto y ocultación por acceso en el SQL.
        $this->bff();
        $this->db->candidates = [20, 30];
        $query = $this->commentQuery(['type' => 'review']);
        hwe_access_filter_comment_query($query);
        $clauses = hwe_access_comment_clauses(['join' => '', 'where' => 'comment_approved = 1'], $query);
        $this->assertStringContainsString('wp_comments.comment_post_ID NOT IN (20,30)', $clauses['where']);
        // Partición por ámbito: en el principal, los productos sin ámbito (y lo que no es producto).
        $this->assertStringContainsString("hwe_cp.post_type NOT IN ('product', 'product_variation')", $clauses['where']);
        $this->assertStringContainsString('hwe_cpm.meta_id IS NULL', $clauses['where']);
    }

    public function testTheCommentQueryCacheKeyDependsOnScopeAndCustomer(): void
    {
        // WP_Comment_Query cachea por sus variables de consulta, no por el SQL. `cache_domain`
        // entra en la clave y no toca el SQL; `comment__not_in` pasa por absint (un centinela
        // negativo llegaría como un id real), así que no se toca.
        $absint = static fn (array $ids) => array_map(static fn ($v) => abs((int) $v), $ids);
        $this->bff('sur');
        $a = $this->commentQuery(['type' => 'review', 'comment__not_in' => [3]]);
        hwe_access_filter_comment_query($a);
        $this->assertSame([3], $absint($a->query_vars['comment__not_in']), 'comment__not_in intacto');
        $this->bff();
        $b = $this->commentQuery(['type' => 'review']);
        hwe_access_filter_comment_query($b);
        $this->assertArrayNotHasKey('comment__not_in', $b->query_vars);
        $this->user = 7;
        $c = $this->commentQuery(['type' => 'review']);
        hwe_access_filter_comment_query($c);
        $domains = [$a->query_vars['cache_domain'], $b->query_vars['cache_domain'], $c->query_vars['cache_domain']];
        $this->assertCount(3, array_unique($domains), 'distinta por ámbito y por cliente');
    }

    public function testTheCommentClausesWorkWithAnEmptyWhere(): void
    {
        $this->bff();
        $this->db->candidates = [20];
        $query = $this->commentQuery([]);
        hwe_access_filter_comment_query($query);
        $clauses = hwe_access_comment_clauses(['join' => '', 'where' => ''], $query);
        $this->assertStringStartsWith('1=1 AND ', $clauses['where']);
    }

    public function testASingleReviewOfAHiddenProductIsNotFound(): void
    {
        Functions\when('get_comment')->alias(static fn (int $id) => (object) ['comment_post_ID' => 55 === $id ? 20 : 10]);
        $this->bff();
        foreach (['/wp/v2/comments/55', '/wp/v2/Comments/55', "/wp/v2/comments/55\n"] as $route) {
            $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $this->restRequest($route)), $route);
        }
        $this->assertNull(hwe_access_guard(null, null, $this->restRequest('/wp/v2/comments/56')));
    }

    public function testSingleReadsGraphqlAndCart(): void
    {
        $this->bff('sur');
        $route = new class {
            public function get_route(): string
            {
                return '/wc/store/v1/products/20';
            }
        };
        $this->assertInstanceOf(\WP_Error::class, hwe_access_guard(null, null, $route));
        $this->assertTrue(hwe_access_graphql_private(false, 'PostObject', (object) ['ID' => 20, 'post_type' => 'product']));

        $removed = [];
        $cart = new class ($removed) {
            public function __construct(public array &$removed)
            {
            }

            public function get_cart(): array
            {
                return ['a' => ['product_id' => 20], 'b' => ['product_id' => 10]];
            }

            public function remove_cart_item(string $key): void
            {
                $this->removed[] = $key;
            }
        };
        hwe_access_clean_cart($cart);
        $this->assertSame(['a'], $removed, 'una concesión revocada retira sus líneas');

        $product = new class {
            public function get_id(): int
            {
                return 20;
            }
        };
        $this->expectExceptionMessage('access_session_required');
        hwe_access_validate_add_to_cart($product);
    }

    public function testAddToCartWithSessionAndWithoutGrantGivesTheGrantReason(): void
    {
        $this->bff('sur');
        $this->user = 7;
        $product = new class {
            public function get_id(): int
            {
                return 20;
            }
        };
        $this->expectExceptionMessage('access_grant_required');
        hwe_access_validate_add_to_cart($product);
    }

    public function testAMembershipRankOrRoleNeverGivesTheGrant(): void
    {
        $this->bff('sur');
        $this->user = 1;
        Functions\when('current_user_can')->justReturn(true);
        $this->assertFalse(hwe_access_can_view_product(20, 1));
    }

    public function testRequestValidationAndApprovalModes(): void
    {
        $this->assertSame('access_session_required', hwe_access_request(0, 'sur', [])['error']);
        $this->assertSame('access_birthdate_invalid', hwe_access_request(7, 'sur', ['birthdate' => '2026-13-40'])['error']);
        $minor = (new \DateTimeImmutable('-17 years'))->format('Y-m-d');
        $this->assertSame('access_underage', hwe_access_request(7, 'sur', ['birthdate' => $minor, 'declaration' => true])['error']);
        $this->assertSame('access_declaration_required', hwe_access_request(7, 'sur', ['birthdate' => '1990-01-01'])['error']);

        $ok = hwe_access_request(7, 'sur', ['birthdate' => '1990-01-01', 'declaration' => true]);
        $this->assertTrue($ok['ok']);
        $this->assertSame('pending', $ok['grant']['status'], 'aprobación manual: queda pendiente');
        $this->assertSame(['birthdate' => '1990-01-01', 'declaration' => 'accepted'], $ok['grant']['data']);

        $this->options['hwe_access_scopes']['sur']['approval'] = 'auto';
        $auto = hwe_access_request(8, 'sur', ['birthdate' => '1990-01-01', 'declaration' => true]);
        $this->assertSame('approved', $auto['grant']['status'], 'aprobación automática');
    }

    public function testDecisionsNeedAReasonToRejectOrRevoke(): void
    {
        hwe_access_request(7, 'sur', ['birthdate' => '1990-01-01', 'declaration' => true]);
        $this->assertSame('access_reason_required', hwe_access_decide(7, 'sur', 'rejected', ' ', 1)['error']);
        $this->assertTrue(hwe_access_decide(7, 'sur', 'rejected', 'Datos incompletos', 1)['ok']);
        $payload = hwe_access_status_payload('sur', 7);
        $this->assertSame(['rejected', 'Datos incompletos'], [$payload['status'], $payload['reason']]);
        $this->assertTrue(hwe_access_decide(7, 'sur', 'approved', '', 1)['ok']);
        $this->assertNull(hwe_access_status_payload('sur', 7)['reason'], 'el motivo solo con rechazo o revocación');
        $this->assertSame('none', hwe_access_status_payload('sur', 9)['status']);
    }

    public function testPublicCollectionsDropWhatIsHidden(): void
    {
        $this->bff();
        $response = fn (array $data) => new \WP_REST_Response($data);
        $request = fn (string $route) => new class ($route) {
            public function __construct(private string $route)
            {
            }

            public function get_route(): string
            {
                return $this->route;
            }
        };
        $reviews = hwe_access_filter_collections($response([['product_id' => 20], ['product_id' => 10]]), null, $request('/wc/store/v1/products/reviews'));
        $this->assertSame([['product_id' => 10]], $reviews->get_data());

        $comments = hwe_access_filter_collections($response([['post' => 30], ['post' => 10]]), null, $request('/wp/v2/comments'));
        $this->assertSame([['post' => 10]], $comments->get_data());

        $this->postMeta[50] = ['_wp_attached_file' => 'hwe-restricted/sur/foto.jpg'];
        $this->postMeta[51] = ['_wp_attached_file' => '2026/12/foto.jpg'];
        $media = hwe_access_filter_collections($response([['id' => 50], ['id' => 51]]), null, $request('/wp/v2/media'));
        $this->assertSame([['id' => 51]], $media->get_data());

        $search = hwe_access_filter_collections($response([['id' => 20, 'subtype' => 'product'], ['id' => 3, 'subtype' => 'post']]), null, $request('/wp/v2/search'));
        $this->assertSame([['id' => 3, 'subtype' => 'post']], $search->get_data());

        $best = hwe_access_filter_collections($response(['items' => [['id' => 20], ['id' => 10]]]), null, $request('/hwe/v1/best-sellers'));
        $this->assertSame(['items' => [['id' => 10]]], $best->get_data());

        Functions\when('wp_parse_url')->alias(static fn ($url, $part) => parse_url($url, $part));
        Functions\when('sanitize_title')->returnArg();
        Functions\when('get_page_by_path')->alias(static fn (string $slug) => 'oculto' === $slug ? (object) ['ID' => 20] : null);
        Functions\when('get_term_by')->justReturn(false);
        $banners = hwe_access_filter_collections(
            $response(['hero' => ['slides' => [['link' => '/products/oculto'], ['link' => '/products/vela'], ['link' => '']]]]),
            null,
            $request('/hwe/v1/banners')
        );
        $this->assertSame([['link' => '/products/vela'], ['link' => '']], $banners->get_data()['hero']['slides']);

        $single = hwe_access_filter_collections($response(['id' => 50]), null, $request('/wp/v2/media/50'));
        $this->assertInstanceOf(\WP_Error::class, $single);
    }

    public function testFeedsOembedAndIndexNow(): void
    {
        $args = hwe_access_feed_args(['status' => ['publish']]);
        $this->assertSame(['key' => '_hwe_scope', 'compare' => 'NOT EXISTS'], $args['meta_query'][0]);
        $this->assertSame(['key' => '_hwe_access', 'compare' => 'NOT EXISTS'], $args['meta_query'][1]);
        $this->bff();
        $this->assertSame(0, hwe_access_oembed_post_id(30));
        $this->assertSame(10, hwe_access_oembed_post_id(10));
        $this->assertFalse(hwe_access_announceable(true, 30));
    }

    public function testPrivacyExportAndErase(): void
    {
        $this->grant(7, 'sur', 'approved');
        $this->db->log[] = ['table' => 'wp_hwe_access_grant_log', 'id' => 1, 'user_id' => 7, 'scope' => 'sur', 'status' => 'approved', 'reason' => '', 'decided_by' => 1, 'created_at' => 'x'];
        Functions\when('get_user_by')->justReturn((object) ['ID' => 7]);
        $export = hwe_access_privacy_export('ana@example.test');
        $this->assertSame(['hwe-access', 'hwe-access-history'], array_column($export['data'], 'group_id'), 'la concesión y su historial');
        $erase = hwe_access_privacy_erase('ana@example.test');
        $this->assertTrue($erase['items_removed']);
        $this->assertSame([], $this->db->rows);
    }
}
