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
 * Sincroniza la carpeta de los medios de un producto (imagen destacada, galería y adjuntos) con
 * su estado: restringido de una tienda → `uploads/hwe-restricted/<ámbito>/`, con un sufijo
 * aleatorio en cada fichero; si deja de estarlo (sin requisito o de vuelta al principal), vuelven
 * a la carpeta pública, con los mismos nombres. Cubre lo subido antes del requisito (producto
 * nuevo, medioteca, importación REST). Idempotente. Límite: si otro producto usa el mismo
 * adjunto, sigue la suerte del último producto guardado.
 */
function hwe_access_restrict_product_media( int $product_id ): void {
	// Sin acceso en uso no hay nada restringido: ni una consulta por imagen en cada guardado.
	if ( ! get_option( HWE_ACCESS_IN_USE_OPTION, false ) ) {
		return;
	}
	$scope = hwe_access_product_restricted_scope( $product_id );
	$ids   = array( (int) get_post_meta( $product_id, '_thumbnail_id', true ) );
	$ids   = array_merge( $ids, array_map( 'intval', explode( ',', (string) get_post_meta( $product_id, '_product_image_gallery', true ) ) ) );
	$child = function_exists( 'get_children' ) ? get_children( array( 'post_parent' => $product_id, 'post_type' => 'attachment', 'fields' => 'ids' ) ) : array();
	$ids   = array_merge( $ids, array_map( 'intval', is_array( $child ) ? array_values( $child ) : array() ) );
	// Las imágenes de sus variaciones (elegidas desde la medioteca: `_thumbnail_id` de cada una).
	$variations = function_exists( 'get_children' ) ? get_children( array( 'post_parent' => $product_id, 'post_type' => 'product_variation', 'fields' => 'ids' ) ) : array();
	foreach ( is_array( $variations ) ? array_values( $variations ) : array() as $variation ) {
		$ids[] = (int) get_post_meta( (int) $variation, '_thumbnail_id', true );
	}
	foreach ( array_unique( array_filter( $ids ) ) as $attachment_id ) {
		hwe_access_restrict_attachment( (int) $attachment_id, $scope, $product_id );
	}
}

/**
 * Ámbitos restringidos de los OTROS productos que usan un adjunto (imagen destacada, galería o
 * padre). Una imagen compartida sigue al más restrictivo: nunca se publica mientras un producto
 * restringido la use.
 *
 * @return list<string>
 */
function hwe_access_attachment_other_scopes( int $attachment_id, int $except_product ): array {
	global $wpdb;
	if ( ! isset( $wpdb ) || ! is_object( $wpdb ) || ! method_exists( $wpdb, 'get_col' ) ) {
		return array();
	}
	$owners = $wpdb->get_col(
		$wpdb->prepare(
			"SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_thumbnail_id' AND meta_value = %d
			UNION SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_product_image_gallery' AND FIND_IN_SET(%d, meta_value)
			UNION SELECT post_parent FROM {$wpdb->posts} WHERE ID = %d AND post_parent > 0", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$attachment_id,
			$attachment_id,
			$attachment_id
		)
	);
	$scopes = array();
	foreach ( array_unique( array_map( 'intval', (array) $owners ) ) as $owner ) {
		// Una variación cuenta como su producto.
		if ( $owner > 0 && 'product_variation' === get_post_type( $owner ) && function_exists( 'wp_get_post_parent_id' ) ) {
			$owner = (int) wp_get_post_parent_id( $owner );
		}
		if ( $owner > 0 && $owner !== $except_product && ! hwe_access_is_deleting( $owner ) && 'product' === get_post_type( $owner ) ) {
			$scope = hwe_access_product_restricted_scope( $owner );
			if ( '' !== $scope ) {
				$scopes[] = $scope;
			}
		}
	}
	return array_values( array_unique( $scopes ) );
}

/** Productos que se están borrando en esta petición: durante el borrado nunca se publica nada. */
function hwe_access_mark_deleting( $post_id ): void {
	$GLOBALS['hwe_access_deleting'][ (int) $post_id ] = true;
}

function hwe_access_is_deleting( int $post_id ): bool {
	return ! empty( $GLOBALS['hwe_access_deleting'][ $post_id ] );
}

/**
 * Mueve un adjunto (con sus tamaños y su original) a la carpeta de `$scope`: la restringida de
 * esa tienda, o la pública con `''`. Al salir de la carpeta pública, cada fichero recibe un
 * sufijo aleatorio (nombre no adivinable); entre carpetas restringidas o de vuelta, conserva el
 * nombre.
 */
function hwe_access_restrict_attachment( int $attachment_id, string $scope, int $product_id = 0 ): void {
	$file = (string) get_post_meta( $attachment_id, '_wp_attached_file', true );
	if ( '' === $file || ( '' !== $scope && ! hwe_scope_is_valid_id( $scope ) ) ) {
		return;
	}
	// Imagen compartida: gana el más restrictivo (falla hacia cerrado). Si otro producto
	// restringido la usa en su carpeta, se queda; si iba a publicarse, se cierra con ese otro.
	$others  = hwe_access_attachment_other_scopes( $attachment_id, $product_id );
	$current = 0 === strpos( $file, HWE_ACCESS_RESTRICTED_UPLOADS . '/' ) ? ( explode( '/', $file, 3 )[1] ?? '' ) : '';
	if ( '' !== $current && in_array( $current, $others, true ) ) {
		return;
	}
	if ( '' === $scope && ! empty( $others ) ) {
		$scope = $others[0];
	}
	$prefix = HWE_ACCESS_RESTRICTED_UPLOADS . '/';
	$public = $file;
	$from   = '';
	if ( 0 === strpos( $file, $prefix ) ) {
		$parts  = explode( '/', $file, 3 );
		$from   = $parts[1] ?? '';
		$public = $parts[2] ?? '';
	}
	if ( $from === $scope || '' === $public ) {
		return;
	}
	$uploads = wp_get_upload_dir();
	$base    = rtrim( (string) ( $uploads['basedir'] ?? '' ), '/' );
	$dir     = dirname( $file );
	$dir     = '.' === $dir ? '' : $dir . '/';
	$pubdir  = dirname( $public );
	$pubdir  = '.' === $pubdir ? '' : $pubdir . '/';
	$target  = '' === $scope ? $pubdir : $prefix . $scope . '/' . $pubdir;
	if ( '' === $base || ! is_file( $base . '/' . $file ) || ( '' !== $target && ! is_dir( $base . '/' . $target ) && ! mkdir( $base . '/' . $target, 0755, true ) ) ) {
		return;
	}
	// Solo al salir de la carpeta pública: sufijo aleatorio antes de la extensión, en TODOS los
	// ficheros (también `-scaled`, el original y cada tamaño).
	$suffix = '' === $from ? '-' . bin2hex( random_bytes( 8 ) ) : '';
	$name   = static function ( string $old ) use ( $suffix ): string {
		if ( '' === $suffix ) {
			return $old;
		}
		$info = pathinfo( $old );
		return $info['filename'] . $suffix . ( isset( $info['extension'] ) ? '.' . $info['extension'] : '' );
	};
	$move = static function ( string $old ) use ( $base, $dir, $target, $name ): string {
		$new = $name( $old );
		if ( is_file( $base . '/' . $dir . $old ) ) {
			rename( $base . '/' . $dir . $old, $base . '/' . $target . $new ); // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename
		}
		return $new;
	};
	$new_file = $target . $move( basename( $file ) );
	update_post_meta( $attachment_id, '_wp_attached_file', $new_file );
	$meta = get_post_meta( $attachment_id, '_wp_attachment_metadata', true );
	if ( is_array( $meta ) ) {
		$meta['file'] = $new_file;
		foreach ( (array) ( $meta['sizes'] ?? array() ) as $size => $info ) {
			if ( '' !== (string) ( $info['file'] ?? '' ) ) {
				$meta['sizes'][ $size ]['file'] = $move( (string) $info['file'] );
			}
		}
		if ( ! empty( $meta['original_image'] ) ) {
			$meta['original_image'] = $move( (string) $meta['original_image'] );
		}
		update_post_meta( $attachment_id, '_wp_attachment_metadata', $meta );
	}
}

/** Al guardar el requisito, el ámbito o las imágenes de un producto, se restringen sus medios. */
function hwe_access_restrict_on_meta( $meta_id, $object_id, $meta_key, $meta_value ): void {
	if ( hwe_access_is_deleting( (int) $object_id ) ) {
		return;
	}
	if ( ! in_array( $meta_key, array( HWE_ACCESS_META, '_hwe_scope', '_thumbnail_id', '_product_image_gallery' ), true ) ) {
		return;
	}
	$type = get_post_type( (int) $object_id );
	if ( 'product' === $type ) {
		hwe_access_restrict_product_media( (int) $object_id );
	} elseif ( 'product_variation' === $type && function_exists( 'wp_get_post_parent_id' ) ) {
		// La imagen de una variación sigue a su producto.
		$parent = (int) wp_get_post_parent_id( (int) $object_id );
		if ( $parent > 0 && ! hwe_access_is_deleting( $parent ) ) {
			hwe_access_restrict_product_media( $parent );
		}
	}
}

/** Un adjunto nuevo de un producto restringido (p. ej. por la REST de Woo), también. */
function hwe_access_restrict_new_attachment( $attachment_id ): void {
	$parent = function_exists( 'wp_get_post_parent_id' ) ? (int) wp_get_post_parent_id( (int) $attachment_id ) : 0;
	$scope  = $parent > 0 && 'product' === get_post_type( $parent ) ? hwe_access_product_restricted_scope( $parent ) : '';
	if ( '' !== $scope ) {
		hwe_access_restrict_attachment( (int) $attachment_id, $scope, $parent );
	}
}

/** Al exigir acceso a una tienda o a una categoría, los medios de sus productos. */
function hwe_access_restrict_products( array $query ): void {
	$ids = get_posts( $query + array( 'post_type' => 'product', 'post_status' => 'any', 'posts_per_page' => -1, 'fields' => 'ids', 'hwe_scope_unpartitioned' => true ) );
	foreach ( (array) $ids as $id ) {
		hwe_access_restrict_product_media( (int) $id );
	}
}

/** Requisito de una categoría guardado o quitado: sus productos (y los de sus subcategorías). */
function hwe_access_restrict_on_term_meta( $meta_id, $term_id, $meta_key, $meta_value ): void {
	if ( HWE_ACCESS_META === $meta_key ) {
		hwe_access_restrict_products( array( 'tax_query' => array( array( 'taxonomy' => 'product_cat', 'terms' => array( (int) $term_id ), 'include_children' => true ) ) ) ); // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_tax_query
	}
}

/** Categorías asignadas a un producto (CRUD de Woo, asignación en bloque, importación). */
function hwe_access_restrict_on_terms( $object_id, $terms = array(), $tt_ids = array(), $taxonomy = '' ): void {
	if ( hwe_access_is_deleting( (int) $object_id ) ) {
		return;
	}
	if ( 'product_cat' === $taxonomy && 'product' === get_post_type( (int) $object_id ) ) {
		hwe_access_restrict_product_media( (int) $object_id );
	}
}

/** Configuración de acceso de una tienda guardada o quitada: los medios de sus productos. */
function hwe_access_restrict_on_scope_saved( string $scope, ?array $config = null ): void {
	if ( hwe_scope_is_valid_id( $scope ) ) {
		hwe_access_restrict_products( array( 'meta_key' => '_hwe_scope', 'meta_value' => $scope ) ); // phpcs:ignore WordPress.DB.SlowDBQuery
	}
}

if ( function_exists( 'add_filter' ) ) {
	add_action( 'before_delete_post', 'hwe_access_mark_deleting', 1, 1 );
	add_action( 'added_post_meta', 'hwe_access_restrict_on_meta', 20, 4 );
	add_action( 'deleted_post_meta', 'hwe_access_restrict_on_meta', 20, 4 );
	add_action( 'deleted_term_meta', 'hwe_access_restrict_on_term_meta', 20, 4 );
	add_action( 'set_object_terms', 'hwe_access_restrict_on_terms', 20, 4 );
	add_action( 'updated_post_meta', 'hwe_access_restrict_on_meta', 20, 4 );
	add_action( 'added_term_meta', 'hwe_access_restrict_on_term_meta', 20, 4 );
	add_action( 'updated_term_meta', 'hwe_access_restrict_on_term_meta', 20, 4 );
	add_action( 'add_attachment', 'hwe_access_restrict_new_attachment', 20, 1 );
	add_action( 'hwe_access_scope_saved', 'hwe_access_restrict_on_scope_saved', 10, 2 );
	add_filter( 'upload_dir', 'hwe_access_upload_dir', 20, 1 );
	add_filter( 'wp_handle_upload_prefilter', 'hwe_access_upload_name', 20, 1 );
	add_filter( 'wp_get_attachment_url', 'hwe_access_attachment_url', 20, 1 );
}
