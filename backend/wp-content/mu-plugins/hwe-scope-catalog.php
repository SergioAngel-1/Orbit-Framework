<?php
/**
 * Plugin Name: HWE — Catálogo por ámbito (tiendas por host)
 * Description: Un producto o una categoría puede pertenecer a una tienda (`_hwe_scope`). Cada
 *              ámbito solo lista y lee los suyos (el principal, los que no tienen ámbito) en
 *              todas las vías públicas y del BFF. Sin productos ni categorías con ámbito, nada
 *              cambia (ni siquiera se añade una condición a las consultas).
 * Author:      Sergio Jauregui
 * Version:     1.0.0
 *
 * VÍAS CUBIERTAS
 * --------------
 * - Listados: toda `WP_Query` de productos y variaciones (GraphQL, Store API, WC REST,
 *   `wp/v2/product`, búsqueda) y toda `WP_Term_Query` de `product_cat` (`wp/v2/product_cat`,
 *   GraphQL, menús de categorías).
 * - Lecturas sueltas: `wc/store/v1/products/<id|slug>`, `wc/v3/products/<id>` (y sus
 *   variaciones), `wp/v2/product/<id>`, `wp/v2/product_cat/<id>` → 404; GraphQL, nodo privado.
 * - Carrito: añadir un producto de otro ámbito se rechaza en la Store API.
 * - Relacionados, más vendidos (`hwe-best-sellers.php`) e IndexNow (`hwe_product_announceable`).
 *
 * El ámbito de la petición es `hwe_request_scope()` (solo con el secreto interno del BFF): una
 * petición pública a `wp/v2` es siempre del principal y nunca ve productos de una tienda. El
 * panel, WP-CLI y las tareas programadas lo ven todo.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/hwe-scope.php';

/** Meta del ámbito de un producto (post) o de una categoría (término). */
const HWE_SCOPE_CATALOG_META = '_hwe_scope';

/** Opción que dice si algún producto o categoría tiene ámbito (si no, nada que filtrar). */
const HWE_SCOPE_CATALOG_OPTION = 'hwe_scope_catalog_in_use';

/** ¿Hay que partir el catálogo en esta petición? */
function hwe_scope_catalog_active(): bool {
	if ( defined( 'WP_CLI' ) && WP_CLI ) {
		return false;
	}
	if ( function_exists( 'wp_doing_cron' ) && wp_doing_cron() ) {
		return false;
	}
	if ( function_exists( 'is_admin' ) && is_admin() && ! ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
		return false;
	}
	return function_exists( 'get_option' ) && (bool) get_option( HWE_SCOPE_CATALOG_OPTION, false );
}

/** Ámbito de un producto ('' = principal). Una variación hereda el de su producto. */
function hwe_scope_of_product( int $product_id ): string {
	if ( $product_id <= 0 || ! function_exists( 'get_post_meta' ) ) {
		return '';
	}
	$scope = (string) get_post_meta( $product_id, HWE_SCOPE_CATALOG_META, true );
	if ( '' === $scope && function_exists( 'wp_get_post_parent_id' ) ) {
		$parent = (int) wp_get_post_parent_id( $product_id );
		if ( $parent > 0 ) {
			$scope = (string) get_post_meta( $parent, HWE_SCOPE_CATALOG_META, true );
		}
	}
	return hwe_scope_is_valid_id( $scope ) ? $scope : '';
}

/** Ámbito de una categoría de producto ('' = principal). */
function hwe_scope_of_term( int $term_id ): string {
	if ( $term_id <= 0 || ! function_exists( 'get_term_meta' ) ) {
		return '';
	}
	$scope = (string) get_term_meta( $term_id, HWE_SCOPE_CATALOG_META, true );
	return hwe_scope_is_valid_id( $scope ) ? $scope : '';
}

/** ¿Ve la petición actual este producto? */
function hwe_scope_product_visible( int $product_id ): bool {
	return ! hwe_scope_catalog_active() || hwe_scope_of_product( $product_id ) === hwe_request_scope();
}

/** Condición de `meta_query` para el ámbito de la petición. */
function hwe_scope_catalog_clause(): array {
	$scope = hwe_request_scope();
	return '' === $scope
		? array( 'key' => HWE_SCOPE_CATALOG_META, 'compare' => 'NOT EXISTS' )
		: array( 'key' => HWE_SCOPE_CATALOG_META, 'value' => $scope, 'compare' => '=' );
}

/** ¿Puede la consulta devolver productos o variaciones? */
function hwe_scope_query_reaches_products( $query ): bool {
	$vars = is_object( $query ) && isset( $query->query_vars ) && is_array( $query->query_vars ) ? $query->query_vars : array();
	$type = $vars['post_type'] ?? '';
	$list = is_array( $type ) ? $type : array( $type );
	return (bool) array_intersect( array( 'product', 'product_variation', 'any' ), $list );
}

/** Parte los listados de productos por ámbito. */
function hwe_scope_catalog_posts( $query ): void {
	if ( ! hwe_scope_catalog_active() || ! hwe_scope_query_reaches_products( $query ) ) {
		return;
	}
	$meta_query   = $query->get( 'meta_query' );
	$meta_query   = is_array( $meta_query ) ? $meta_query : array();
	$meta_query[] = hwe_scope_catalog_clause();
	$query->set( 'meta_query', $meta_query );
}

/** Parte los listados de categorías de producto por ámbito. */
function hwe_scope_catalog_terms( $query ): void {
	if ( ! hwe_scope_catalog_active() || ! is_object( $query ) || ! isset( $query->query_vars ) ) {
		return;
	}
	$taxonomy = (array) ( $query->query_vars['taxonomy'] ?? array() );
	if ( ! in_array( 'product_cat', $taxonomy, true ) ) {
		return;
	}
	$meta_query   = $query->query_vars['meta_query'] ?? array();
	$meta_query   = is_array( $meta_query ) ? $meta_query : array();
	$meta_query[] = hwe_scope_catalog_clause();
	$query->query_vars['meta_query'] = $meta_query;
}

/** Id del producto de una ruta REST suelta (`<id>` o `<slug>` en la Store API), o 0. */
function hwe_scope_route_product_id( string $route ): int {
	if ( preg_match( '#^/wc/v3/products/(\d+)(/variations/\d+)?$#', $route, $m )
		|| preg_match( '#^/wp/v2/product/(\d+)$#', $route, $m )
		|| preg_match( '#^/wc/store/v1/products/(\d+)$#', $route, $m ) ) {
		return (int) $m[1];
	}
	if ( preg_match( '#^/wc/store/v1/products/([^/]+)$#', $route, $m ) && function_exists( 'get_page_by_path' ) ) {
		$post = get_page_by_path( sanitize_title( urldecode( $m[1] ) ), OBJECT, 'product' );
		return is_object( $post ) ? (int) $post->ID : 0;
	}
	return 0;
}

/**
 * 404 a la lectura suelta de un producto o una categoría de otro ámbito.
 *
 * @param mixed $result
 * @param mixed $server
 * @param mixed $request
 * @return mixed
 */
function hwe_scope_catalog_guard( $result, $server = null, $request = null ) {
	if ( null !== $result || ! is_object( $request ) || ! method_exists( $request, 'get_route' ) || ! hwe_scope_catalog_active() ) {
		return $result;
	}
	$route   = (string) $request->get_route();
	$product = hwe_scope_route_product_id( $route );
	if ( $product > 0 && ! hwe_scope_product_visible( $product ) ) {
		return new WP_Error( 'hwe_scope_not_found', 'No encontrado.', array( 'status' => 404 ) );
	}
	if ( preg_match( '#^/wp/v2/product_cat/(\d+)$#', $route, $m ) && hwe_scope_of_term( (int) $m[1] ) !== hwe_request_scope() ) {
		return new WP_Error( 'hwe_scope_not_found', 'No encontrado.', array( 'status' => 404 ) );
	}
	return $result;
}

/** Id de un objeto de modelo de GraphQL (post, producto o término). */
function hwe_scope_model_object_id( $data ): array {
	if ( is_object( $data ) ) {
		if ( isset( $data->term_id, $data->taxonomy ) ) {
			return array( 'term', (int) $data->term_id, (string) $data->taxonomy );
		}
		if ( method_exists( $data, 'get_id' ) ) {
			return array( 'post', (int) $data->get_id(), '' );
		}
		if ( isset( $data->ID, $data->post_type ) ) {
			return array( 'post', (int) $data->ID, (string) $data->post_type );
		}
	}
	return array( '', 0, '' );
}

/**
 * GraphQL: un producto o una categoría de otro ámbito es un nodo privado (sale `null`).
 *
 * @param mixed $is_private
 * @param mixed $model_name
 * @param mixed $data
 * @return mixed
 */
function hwe_scope_graphql_private( $is_private, $model_name = '', $data = null ) {
	if ( true === $is_private || ! hwe_scope_catalog_active() ) {
		return $is_private;
	}
	list( $kind, $id, $type ) = hwe_scope_model_object_id( $data );
	if ( 'term' === $kind && 'product_cat' === $type ) {
		return hwe_scope_of_term( $id ) !== hwe_request_scope() ? true : $is_private;
	}
	if ( 'post' === $kind && $id > 0 ) {
		$post_type = '' !== $type ? $type : ( function_exists( 'get_post_type' ) ? (string) get_post_type( $id ) : '' );
		if ( in_array( $post_type, array( 'product', 'product_variation' ), true ) && ! hwe_scope_product_visible( $id ) ) {
			return true;
		}
	}
	return $is_private;
}

/**
 * Store API: no se añade al carrito un producto de otro ámbito.
 *
 * @param mixed $product
 */
function hwe_scope_validate_add_to_cart( $product ): void {
	$id = is_object( $product ) && method_exists( $product, 'get_id' ) ? (int) $product->get_id() : 0;
	if ( $id <= 0 || hwe_scope_product_visible( $id ) ) {
		return;
	}
	if ( class_exists( '\Automattic\WooCommerce\StoreApi\Exceptions\RouteException' ) ) {
		throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException( 'hwe_scope_not_found', 'Este producto no está disponible en esta tienda.', 404 );
	}
	throw new \RuntimeException( 'Este producto no está disponible en esta tienda.' );
}

/**
 * Relacionados: solo del ámbito de la petición.
 *
 * @param mixed $ids
 * @return mixed
 */
function hwe_scope_related_products( $ids ) {
	if ( ! is_array( $ids ) || ! hwe_scope_catalog_active() ) {
		return $ids;
	}
	return array_values( array_filter( $ids, static fn ( $id ) => hwe_scope_product_visible( (int) $id ) ) );
}

/** IndexNow: un producto de una tienda nunca se anuncia con la URL del principal. */
function hwe_scope_announceable( $announce, $product_id = 0 ) {
	return '' !== hwe_scope_of_product( (int) $product_id ) ? false : $announce;
}

/** Marca que el catálogo tiene ámbitos al guardar uno (activa la partición). */
function hwe_scope_catalog_mark_in_use( $meta_id, $object_id, $meta_key, $meta_value ): void {
	if ( HWE_SCOPE_CATALOG_META === $meta_key && '' !== (string) $meta_value && function_exists( 'update_option' ) ) {
		update_option( HWE_SCOPE_CATALOG_OPTION, 1, true );
	}
}

// ── Panel: el ámbito de un producto ───────────────────────────────────────────

function hwe_scope_catalog_metabox(): void {
	add_meta_box( 'hwe-scope', 'Tienda (ámbito)', 'hwe_scope_catalog_metabox_render', 'product', 'side' );
}

function hwe_scope_catalog_metabox_render( $post ): void {
	$value = is_object( $post ) ? (string) get_post_meta( (int) $post->ID, HWE_SCOPE_CATALOG_META, true ) : '';
	wp_nonce_field( 'hwe_scope_product', 'hwe_scope_nonce' );
	echo '<p><input type="text" name="hwe_scope" class="widefat" value="' . esc_attr( $value ) . '" pattern="[a-z][a-z0-9-]{0,39}"></p>';
	echo '<p class="description">Vacío: tienda principal. Si no, el identificador de la tienda (`HWE_HOSTS`).</p>';
}

function hwe_scope_catalog_save( int $post_id ): void {
	if ( ! isset( $_POST['hwe_scope_nonce'] ) || ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['hwe_scope_nonce'] ) ), 'hwe_scope_product' ) ) {
		return;
	}
	if ( ! current_user_can( 'edit_post', $post_id ) ) {
		return;
	}
	$scope = isset( $_POST['hwe_scope'] ) ? sanitize_text_field( wp_unslash( $_POST['hwe_scope'] ) ) : '';
	if ( '' === $scope ) {
		delete_post_meta( $post_id, HWE_SCOPE_CATALOG_META );
	} elseif ( hwe_scope_is_valid_id( $scope ) ) {
		update_post_meta( $post_id, HWE_SCOPE_CATALOG_META, $scope );
	}
}

if ( function_exists( 'add_action' ) ) {
	add_action( 'pre_get_posts', 'hwe_scope_catalog_posts', 20, 1 );
	add_action( 'pre_get_terms', 'hwe_scope_catalog_terms', 20, 1 );
	add_filter( 'rest_pre_dispatch', 'hwe_scope_catalog_guard', 15, 3 );
	add_filter( 'graphql_data_is_private', 'hwe_scope_graphql_private', 20, 3 );
	add_action( 'woocommerce_store_api_validate_add_to_cart', 'hwe_scope_validate_add_to_cart', 5, 1 );
	add_filter( 'woocommerce_related_products', 'hwe_scope_related_products', 20, 1 );
	add_filter( 'hwe_product_announceable', 'hwe_scope_announceable', 10, 2 );
	add_action( 'added_post_meta', 'hwe_scope_catalog_mark_in_use', 10, 4 );
	add_action( 'updated_post_meta', 'hwe_scope_catalog_mark_in_use', 10, 4 );
	add_action( 'added_term_meta', 'hwe_scope_catalog_mark_in_use', 10, 4 );
	add_action( 'updated_term_meta', 'hwe_scope_catalog_mark_in_use', 10, 4 );
	add_action( 'add_meta_boxes_product', 'hwe_scope_catalog_metabox' );
	add_action( 'save_post_product', 'hwe_scope_catalog_save', 10, 1 );
}
