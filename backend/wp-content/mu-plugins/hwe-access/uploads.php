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

if ( function_exists( 'add_filter' ) ) {
	add_filter( 'upload_dir', 'hwe_access_upload_dir', 20, 1 );
	add_filter( 'wp_handle_upload_prefilter', 'hwe_access_upload_name', 20, 1 );
	add_filter( 'wp_get_attachment_url', 'hwe_access_attachment_url', 20, 1 );
}
