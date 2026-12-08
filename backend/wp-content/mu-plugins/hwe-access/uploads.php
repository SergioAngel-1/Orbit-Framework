<?php
/**
 * Medios restringidos (acceso por concesión): las imágenes que se suben a un producto que exige
 * acceso van a `uploads/hwe-restricted/<ámbito>/…`, con un sufijo aleatorio en el nombre (no
 * adivinable), y su URL apunta al host de su tienda (`HWE_HOSTS`). Caddy cierra esa carpeta en
 * el dominio público y la sirve solo en el sitio de la tienda; `/api/media` la rechaza siempre;
 * `wp/v2/media` no la lista. Sin acceso configurado, nada cambia.
 */

defined( 'ABSPATH' ) || exit;

/** Ámbito restringido del producto al que se sube un medio ('' si no es restringido). */
function hwe_access_upload_scope(): string {
	$post_id = isset( $_REQUEST['post_id'] ) ? (int) $_REQUEST['post_id'] : 0; // phpcs:ignore WordPress.Security.NonceVerification
	if ( $post_id <= 0 || ! get_option( HWE_ACCESS_IN_USE_OPTION, false ) ) {
		return '';
	}
	if ( 'product' !== get_post_type( $post_id ) || '' === hwe_access_product_requirement( $post_id ) ) {
		return '';
	}
	// Solo los de una TIENDA: un medio del sitio principal no tiene otro host que lo sirva
	// (límite de la v1: los productos con acceso del principal conservan su carpeta).
	return hwe_access_product_scope( $post_id );
}

/**
 * Carpeta de subida de un medio restringido.
 *
 * @param array<string,mixed> $uploads
 * @return array<string,mixed>
 */
function hwe_access_upload_dir( $uploads ) {
	$scope = hwe_access_upload_scope();
	if ( '' === $scope || ! is_array( $uploads ) ) {
		return $uploads;
	}
	$sub               = '/' . HWE_ACCESS_RESTRICTED_UPLOADS . '/' . $scope . (string) ( $uploads['subdir'] ?? '' );
	$uploads['path']   = (string) $uploads['basedir'] . $sub;
	$uploads['url']    = (string) $uploads['baseurl'] . $sub;
	$uploads['subdir'] = $sub;
	return $uploads;
}

/**
 * Nombre no adivinable para un medio restringido.
 *
 * @param array<string,mixed> $file
 * @return array<string,mixed>
 */
function hwe_access_upload_name( $file ) {
	if ( ! is_array( $file ) || '' === hwe_access_upload_scope() || empty( $file['name'] ) ) {
		return $file;
	}
	$info         = pathinfo( (string) $file['name'] );
	$ext          = isset( $info['extension'] ) ? '.' . $info['extension'] : '';
	$file['name'] = sanitize_file_name( $info['filename'] ) . '-' . bin2hex( random_bytes( 8 ) ) . $ext;
	return $file;
}

/** Origen público de un ámbito según `HWE_HOSTS` (el primer host), o ''. */
function hwe_access_scope_origin( string $scope ): string {
	$raw = defined( 'HWE_HOSTS' ) ? (string) HWE_HOSTS : '';
	$map = '' !== $raw ? json_decode( $raw, true ) : null;
	$host = is_array( $map ) ? ( $map['scopes'][ $scope ]['hosts'][0] ?? '' ) : '';
	$host = is_string( $host ) && preg_match( '/^[a-z0-9.-]+$/', $host ) ? $host : '';
	return '' === $host ? '' : 'https://' . $host;
}

/** URL de un medio restringido: en el host de su tienda. */
function hwe_access_attachment_url( $url ) {
	if ( ! is_string( $url ) || ! preg_match( '#/wp-content/uploads/' . HWE_ACCESS_RESTRICTED_UPLOADS . '/([a-z][a-z0-9-]{0,39})/#', $url, $m ) ) {
		return $url;
	}
	$origin = hwe_access_scope_origin( $m[1] );
	if ( '' === $origin ) {
		return $url;
	}
	$path = (string) wp_parse_url( $url, PHP_URL_PATH );
	return $origin . $path;
}

// ── Medios subidos antes del requisito ──────────────────────────────────────

/** Ámbito restringido de un producto (tienda con requisito de acceso), o ''. */
function hwe_access_product_restricted_scope( int $product_id ): string {
	$scope = hwe_access_product_scope( $product_id );
	return '' !== $scope && '' !== hwe_access_product_requirement( $product_id ) ? $scope : '';
}

/**
 * Mueve los medios de un producto restringido de una tienda (imagen destacada, galería y
 * adjuntos) a `uploads/hwe-restricted/<ámbito>/`, con nombre no adivinable. Cubre lo subido antes
 * de que el producto tuviera el requisito: producto nuevo, medioteca o importación REST.
 * Idempotente. Límite: si otro producto usa el mismo adjunto, también deja de verse fuera.
 */
function hwe_access_restrict_product_media( int $product_id ): void {
	$scope = hwe_access_product_restricted_scope( $product_id );
	if ( '' === $scope ) {
		return;
	}
	$ids   = array( (int) get_post_meta( $product_id, '_thumbnail_id', true ) );
	$ids   = array_merge( $ids, array_map( 'intval', explode( ',', (string) get_post_meta( $product_id, '_product_image_gallery', true ) ) ) );
	$child = function_exists( 'get_children' ) ? get_children( array( 'post_parent' => $product_id, 'post_type' => 'attachment', 'fields' => 'ids' ) ) : array();
	$ids   = array_merge( $ids, array_map( 'intval', is_array( $child ) ? array_values( $child ) : array() ) );
	foreach ( array_unique( array_filter( $ids ) ) as $attachment_id ) {
		hwe_access_restrict_attachment( (int) $attachment_id, $scope );
	}
}

/** Mueve un adjunto (y sus tamaños) a la carpeta restringida del ámbito. */
function hwe_access_restrict_attachment( int $attachment_id, string $scope ): void {
	$file = (string) get_post_meta( $attachment_id, '_wp_attached_file', true );
	if ( '' === $file || 0 === strpos( $file, HWE_ACCESS_RESTRICTED_UPLOADS . '/' ) || ! hwe_scope_is_valid_id( $scope ) ) {
		return;
	}
	$uploads = wp_get_upload_dir();
	$base    = rtrim( (string) ( $uploads['basedir'] ?? '' ), '/' );
	$dir     = dirname( $file );
	$dir     = '.' === $dir ? '' : $dir . '/';
	$target  = HWE_ACCESS_RESTRICTED_UPLOADS . '/' . $scope . '/' . $dir;
	if ( '' === $base || ! is_file( $base . '/' . $file ) || ( ! is_dir( $base . '/' . $target ) && ! mkdir( $base . '/' . $target, 0755, true ) ) ) {
		return;
	}
	$suffix = '-' . bin2hex( random_bytes( 8 ) );
	$rename = static function ( string $name ) use ( $suffix ): string {
		$info = pathinfo( $name );
		$ext  = isset( $info['extension'] ) ? '.' . $info['extension'] : '';
		return $info['filename'] . $suffix . $ext;
	};
	$stem = pathinfo( $file, PATHINFO_FILENAME );
	// Los tamaños (`foto-300x300.jpg`) llevan el sufijo tras el nombre base: `foto-<sufijo>-300x300.jpg`.
	$size_name = static function ( string $name ) use ( $stem, $suffix ): string {
		return 0 === strpos( $name, $stem ) ? $stem . $suffix . substr( $name, strlen( $stem ) ) : $name;
	};
	$new_file = $target . $rename( basename( $file ) );
	if ( ! rename( $base . '/' . $file, $base . '/' . $new_file ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename
		return;
	}
	update_post_meta( $attachment_id, '_wp_attached_file', $new_file );
	$meta = get_post_meta( $attachment_id, '_wp_attachment_metadata', true );
	if ( is_array( $meta ) ) {
		$meta['file'] = $new_file;
		foreach ( (array) ( $meta['sizes'] ?? array() ) as $size => $info ) {
			$old = (string) ( $info['file'] ?? '' );
			if ( '' === $old ) {
				continue;
			}
			$new = $size_name( $old );
			if ( is_file( $base . '/' . $dir . $old ) ) {
				rename( $base . '/' . $dir . $old, $base . '/' . $target . $new ); // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename
			}
			$meta['sizes'][ $size ]['file'] = $new;
		}
		if ( ! empty( $meta['original_image'] ) && is_file( $base . '/' . $dir . $meta['original_image'] ) ) {
			$original = $rename( (string) $meta['original_image'] );
			rename( $base . '/' . $dir . $meta['original_image'], $base . '/' . $target . $original ); // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename
			$meta['original_image'] = $original;
		}
		update_post_meta( $attachment_id, '_wp_attachment_metadata', $meta );
	}
}

/** Al guardar el requisito, el ámbito o las imágenes de un producto, se restringen sus medios. */
function hwe_access_restrict_on_meta( $meta_id, $object_id, $meta_key, $meta_value ): void {
	if ( ! in_array( $meta_key, array( HWE_ACCESS_META, '_hwe_scope', '_thumbnail_id', '_product_image_gallery' ), true ) ) {
		return;
	}
	if ( 'product' === get_post_type( (int) $object_id ) ) {
		hwe_access_restrict_product_media( (int) $object_id );
	}
}

/** Un adjunto nuevo de un producto restringido (p. ej. por la REST de Woo), también. */
function hwe_access_restrict_new_attachment( $attachment_id ): void {
	$parent = function_exists( 'wp_get_post_parent_id' ) ? (int) wp_get_post_parent_id( (int) $attachment_id ) : 0;
	$scope  = $parent > 0 && 'product' === get_post_type( $parent ) ? hwe_access_product_restricted_scope( $parent ) : '';
	if ( '' !== $scope ) {
		hwe_access_restrict_attachment( (int) $attachment_id, $scope );
	}
}

/** Al exigir acceso a una tienda o a una categoría, los medios de sus productos. */
function hwe_access_restrict_products( array $query ): void {
	$ids = get_posts( $query + array( 'post_type' => 'product', 'post_status' => 'any', 'posts_per_page' => -1, 'fields' => 'ids', 'hwe_scope_unpartitioned' => true ) );
	foreach ( (array) $ids as $id ) {
		hwe_access_restrict_product_media( (int) $id );
	}
}

/** Requisito guardado en una categoría: sus productos (y los de sus subcategorías). */
function hwe_access_restrict_on_term_meta( $meta_id, $term_id, $meta_key, $meta_value ): void {
	if ( HWE_ACCESS_META === $meta_key && '' !== hwe_access_meta_requirement( (string) $meta_value ) ) {
		hwe_access_restrict_products( array( 'tax_query' => array( array( 'taxonomy' => 'product_cat', 'terms' => array( (int) $term_id ), 'include_children' => true ) ) ) ); // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_tax_query
	}
}

if ( function_exists( 'add_filter' ) ) {
	add_action( 'added_post_meta', 'hwe_access_restrict_on_meta', 20, 4 );
	add_action( 'updated_post_meta', 'hwe_access_restrict_on_meta', 20, 4 );
	add_action( 'added_term_meta', 'hwe_access_restrict_on_term_meta', 20, 4 );
	add_action( 'updated_term_meta', 'hwe_access_restrict_on_term_meta', 20, 4 );
	add_action( 'add_attachment', 'hwe_access_restrict_new_attachment', 20, 1 );
	add_action(
		'hwe_access_scope_saved',
		static function ( string $scope, ?array $config ): void {
			if ( null !== $config ) {
				hwe_access_restrict_products( array( 'meta_key' => '_hwe_scope', 'meta_value' => $scope ) ); // phpcs:ignore WordPress.DB.SlowDBQuery
			}
		},
		10,
		2
	);
	add_filter( 'upload_dir', 'hwe_access_upload_dir', 20, 1 );
	add_filter( 'wp_handle_upload_prefilter', 'hwe_access_upload_name', 20, 1 );
	add_filter( 'wp_get_attachment_url', 'hwe_access_attachment_url', 20, 1 );
}
