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

    public function testWhenAStoreProductGetsAnAccessRequirementItsExistingMediaMoveToTheRestrictedFolder(): void
    {
        // Imágenes subidas antes del requisito (producto nuevo, medioteca o importación REST).
        $base = sys_get_temp_dir() . '/hwe-restrict-' . bin2hex(random_bytes(4));
        mkdir($base . '/2026/12', 0777, true);
        file_put_contents($base . '/2026/12/foto.jpg', 'principal');
        file_put_contents($base . '/2026/12/foto-300x300.jpg', 'miniatura');
        $meta = [
            20 => ['_hwe_scope' => 'sur', '_thumbnail_id' => '90', '_product_image_gallery' => ''],
            90 => [
                '_wp_attached_file' => '2026/12/foto.jpg',
                '_wp_attachment_metadata' => ['file' => '2026/12/foto.jpg', 'sizes' => ['medium' => ['file' => 'foto-300x300.jpg']]],
            ],
        ];
        Functions\when('get_post_meta')->alias(static function (int $id, string $k) use (&$meta) {
            return $meta[$id][$k] ?? '';
        });
        Functions\when('update_post_meta')->alias(static function (int $id, string $k, $v) use (&$meta) {
            $meta[$id][$k] = $v;
            return true;
        });
        Functions\when('wp_get_upload_dir')->justReturn(['basedir' => $base]);
        Functions\when('get_children')->justReturn([]);

        hwe_access_restrict_product_media(20);

        $file = $meta[90]['_wp_attached_file'];
        $this->assertMatchesRegularExpression('#^hwe-restricted/sur/2026/12/foto-[0-9a-f]{16}\.jpg$#', $file);
        $this->assertFileExists($base . '/' . $file);
        $this->assertFileDoesNotExist($base . '/2026/12/foto.jpg', 'la URL pública deja de servirla');
        $this->assertSame($file, $meta[90]['_wp_attachment_metadata']['file']);
        $thumb = $meta[90]['_wp_attachment_metadata']['sizes']['medium']['file'];
        $this->assertMatchesRegularExpression('#^foto-300x300-[0-9a-f]{16}\.jpg$#', $thumb);
        $this->assertFileExists($base . '/hwe-restricted/sur/2026/12/' . $thumb);
        $this->assertFileDoesNotExist($base . '/2026/12/foto-300x300.jpg');

        // Idempotente: una segunda pasada no la vuelve a mover.
        hwe_access_restrict_product_media(20);
        $this->assertSame($file, $meta[90]['_wp_attached_file']);
    }

    /** Medios de un producto en un directorio temporal, con su meta en memoria. */
    private function mediaFixture(array &$meta, array $files): string
    {
        $base = sys_get_temp_dir() . '/hwe-restrict-' . bin2hex(random_bytes(4));
        foreach ($files as $file) {
            if (!is_dir(dirname($base . '/' . $file))) {
                mkdir(dirname($base . '/' . $file), 0777, true);
            }
            file_put_contents($base . '/' . $file, 'x');
        }
        Functions\when('get_post_meta')->alias(static function (int $id, string $k) use (&$meta) {
            return $meta[$id][$k] ?? '';
        });
        Functions\when('update_post_meta')->alias(static function (int $id, string $k, $v) use (&$meta) {
            $meta[$id][$k] = $v;
            return true;
        });
        Functions\when('wp_get_upload_dir')->justReturn(['basedir' => $base]);
        Functions\when('get_children')->justReturn([]);
        return $base;
    }

    public function testAScaledImageGetsTheSuffixOnEveryFile(): void
    {
        // WordPress guarda `foto-scaled.jpg`, el original `foto.jpg` y tamaños `foto-300x200.jpg`.
        $meta = [
            20 => ['_hwe_scope' => 'sur', '_thumbnail_id' => '90'],
            90 => [
                '_wp_attached_file' => '2026/12/foto-scaled.jpg',
                '_wp_attachment_metadata' => ['file' => '2026/12/foto-scaled.jpg', 'original_image' => 'foto.jpg', 'sizes' => ['medium' => ['file' => 'foto-300x200.jpg']]],
            ],
        ];
        $base = $this->mediaFixture($meta, ['2026/12/foto-scaled.jpg', '2026/12/foto.jpg', '2026/12/foto-300x200.jpg']);
        hwe_access_restrict_product_media(20);
        $m = $meta[90]['_wp_attachment_metadata'];
        foreach ([basename($m['file']), $m['original_image'], $m['sizes']['medium']['file']] as $name) {
            $this->assertMatchesRegularExpression('/-[0-9a-f]{16}\.jpg$/', $name, $name);
            $this->assertFileExists($base . '/hwe-restricted/sur/2026/12/' . $name);
        }
        $this->assertSame([], glob($base . '/2026/12/*'), 'nada queda en la carpeta pública');
    }

    public function testRemovingTheRequirementMovesTheMediaBack(): void
    {
        $meta = [
            20 => ['_thumbnail_id' => '90'],
            90 => [
                '_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg',
                '_wp_attachment_metadata' => ['file' => 'hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', 'sizes' => ['medium' => ['file' => 'foto-300x300-0123456789abcdef.jpg']]],
            ],
        ];
        $base = $this->mediaFixture($meta, ['hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', 'hwe-restricted/sur/2026/12/foto-300x300-0123456789abcdef.jpg']);
        // El producto 20 ya no tiene ámbito (vuelve al principal): sus medios, a la carpeta pública.
        hwe_access_restrict_product_media(20);
        $this->assertSame('2026/12/foto-0123456789abcdef.jpg', $meta[90]['_wp_attached_file']);
        $this->assertFileExists($base . '/2026/12/foto-0123456789abcdef.jpg');
        $this->assertFileExists($base . '/2026/12/foto-300x300-0123456789abcdef.jpg');
        $this->assertFileDoesNotExist($base . '/hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg');
    }

    public function testAssigningCategoriesToAProductSyncsItsMedia(): void
    {
        // Producto nuevo por el CRUD de Woo o asignación en bloque: `set_object_terms`.
        $meta = [
            20 => ['_hwe_scope' => 'sur', '_thumbnail_id' => '90'],
            90 => ['_wp_attached_file' => '2026/12/foto.jpg', '_wp_attachment_metadata' => ['file' => '2026/12/foto.jpg']],
        ];
        $base = $this->mediaFixture($meta, ['2026/12/foto.jpg']);
        hwe_access_restrict_on_terms(20, [5], [5], 'product_cat');
        $this->assertStringStartsWith('hwe-restricted/sur/', $meta[90]['_wp_attached_file']);
        $this->assertFileDoesNotExist($base . '/2026/12/foto.jpg');
    }

    public function testRemovingTheRequirementOfACategoryOrAStoreSyncsItsProducts(): void
    {
        $meta = [
            20 => ['_thumbnail_id' => '90'],
            90 => ['_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', '_wp_attachment_metadata' => []],
        ];
        $base = $this->mediaFixture($meta, ['hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg']);
        Functions\when('get_posts')->justReturn([20]);
        hwe_access_restrict_on_term_meta(1, 5, '_hwe_access', '');
        $this->assertSame('2026/12/foto-0123456789abcdef.jpg', $meta[90]['_wp_attached_file'], 'categoría sin requisito');
        $this->assertFileExists($base . '/2026/12/foto-0123456789abcdef.jpg');

        $meta[90]['_wp_attached_file'] = '2026/12/foto-0123456789abcdef.jpg';
        $meta[20]['_hwe_scope'] = 'sur';
        hwe_access_restrict_on_scope_saved('sur', ['requirement' => 'grant']);
        $this->assertStringStartsWith('hwe-restricted/sur/', $meta[90]['_wp_attached_file'], 'tienda con requisito');
    }

    /** `$wpdb` que dice qué productos usan un adjunto (destacada, galería o padre). */
    private function owners(array $productIds): void
    {
        $GLOBALS['wpdb'] = new class ($productIds) {
            public string $posts = 'wp_posts';
            public string $postmeta = 'wp_postmeta';

            public function __construct(private array $ids)
            {
            }

            public function prepare(string $sql, ...$args): string
            {
                return $sql;
            }

            public function get_col(string $sql): array
            {
                return $this->ids;
            }
        };
    }

    public function testDeletingARestrictedProductNeverPublishesItsMedia(): void
    {
        // Al borrar (o vaciar la papelera), WordPress borra sus metas: `_hwe_scope` cae y el
        // producto deja de parecer restringido. Durante el borrado no se publica nada.
        $meta = [
            20 => ['_thumbnail_id' => '90'],
            90 => ['_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', '_wp_attachment_metadata' => []],
        ];
        $base = $this->mediaFixture($meta, ['hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg']);
        $this->owners([20]);
        hwe_access_mark_deleting(20);
        hwe_access_restrict_on_meta(1, 20, '_hwe_scope', 'sur');
        hwe_access_restrict_on_terms(20, [], [], 'product_cat');
        $this->assertSame('hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', $meta[90]['_wp_attached_file']);
        $this->assertFileExists($base . '/hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg');
    }

    public function testASharedImageKeepsTheMostRestrictiveState(): void
    {
        // La imagen 90 la usan el producto 20 (público) y el 21 (restringido de «sur»).
        $meta = [
            20 => ['_thumbnail_id' => '90'],
            21 => ['_hwe_scope' => 'sur', '_thumbnail_id' => '90'],
            90 => ['_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', '_wp_attachment_metadata' => []],
        ];
        $this->mediaFixture($meta, ['hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg']);
        $this->owners([20, 21]);
        hwe_access_restrict_product_media(20);
        $this->assertSame('hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', $meta[90]['_wp_attached_file'], 'guardar el público no la publica');

        // Y en público, si el restringido la usa, se cierra.
        $meta[90]['_wp_attached_file'] = '2026/12/foto.jpg';
        $base = $this->mediaFixture($meta, ['2026/12/foto.jpg']);
        hwe_access_restrict_product_media(20);
        $this->assertStringStartsWith('hwe-restricted/sur/', $meta[90]['_wp_attached_file']);
        $this->assertFileDoesNotExist($base . '/2026/12/foto.jpg');
    }

    public function testWithAccessNotInUseSavingAProductQueriesNothing(): void
    {
        $this->options['hwe_access_in_use'] = 0;
        $meta = [20 => ['_thumbnail_id' => '90'], 90 => ['_wp_attached_file' => '2026/12/foto.jpg']];
        $this->mediaFixture($meta, ['2026/12/foto.jpg']);
        $queries = 0;
        $GLOBALS['wpdb'] = new class ($queries) {
            public string $posts = 'wp_posts';
            public string $postmeta = 'wp_postmeta';

            public function __construct(public int &$queries)
            {
            }

            public function prepare(string $sql, ...$args): string
            {
                return $sql;
            }

            public function get_col(string $sql): array
            {
                $this->queries++;
                return [];
            }
        };
        hwe_access_restrict_product_media(20);
        $this->assertSame(0, $queries);
    }

    public function testVariationImagesFollowTheProduct(): void
    {
        // Imagen de una variación elegida desde la medioteca (`_thumbnail_id` de la variación).
        $meta = [
            20 => ['_hwe_scope' => 'sur'],
            201 => ['_thumbnail_id' => '91'],
            91 => ['_wp_attached_file' => '2026/12/rojo.jpg', '_wp_attachment_metadata' => []],
        ];
        $this->mediaFixture($meta, ['2026/12/rojo.jpg']);
        Functions\when('get_children')->alias(static fn (array $args) => 'product_variation' === ($args['post_type'] ?? '') ? [201 => 201] : []);
        hwe_access_restrict_product_media(20);
        $this->assertStringStartsWith('hwe-restricted/sur/', $meta[91]['_wp_attached_file']);

        // Guardar la imagen de la variación sincroniza su producto.
        $meta[91]['_wp_attached_file'] = '2026/12/azul.jpg';
        $this->mediaFixture($meta, ['2026/12/azul.jpg']);
        Functions\when('get_children')->alias(static fn (array $args) => 'product_variation' === ($args['post_type'] ?? '') ? [201 => 201] : []);
        Functions\when('get_post_type')->alias(static fn (int $id) => 201 === $id ? 'product_variation' : 'product');
        Functions\when('wp_get_post_parent_id')->alias(static fn (int $id) => 201 === $id ? 20 : 0);
        hwe_access_restrict_on_meta(1, 201, '_thumbnail_id', '91');
        $this->assertStringStartsWith('hwe-restricted/sur/', $meta[91]['_wp_attached_file']);
    }

    public function testAVariationIsAnOwnerInTheSharedImageRule(): void
    {
        // La imagen 90 la usan el producto 20 (público) y la variación 201 del 21 (restringido).
        $meta = [
            20 => ['_thumbnail_id' => '90'],
            21 => ['_hwe_scope' => 'sur'],
            90 => ['_wp_attached_file' => 'hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', '_wp_attachment_metadata' => []],
        ];
        $this->mediaFixture($meta, ['hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg']);
        $this->owners([20, 201]);
        Functions\when('get_post_type')->alias(static fn (int $id) => 201 === $id ? 'product_variation' : 'product');
        Functions\when('wp_get_post_parent_id')->alias(static fn (int $id) => 201 === $id ? 21 : 0);
        hwe_access_restrict_product_media(20);
        $this->assertSame('hwe-restricted/sur/2026/12/foto-0123456789abcdef.jpg', $meta[90]['_wp_attached_file']);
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
