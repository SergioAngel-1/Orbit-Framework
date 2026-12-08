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

/** Taxonomías de producto que se parten por ámbito. */
const HWE_SCOPE_TAXONOMIES = array( 'product_cat', 'product_tag', 'product_brand' );

/** Opción que dice si algún producto o categoría tiene ámbito (si no, nada que filtrar). */
const HWE_SCOPE_CATALOG_OPTION = 'hwe_scope_catalog_in_use';

/**
 * ¿Es una petición de administración o de integración (panel, WP-CLI, cron, o la REST con un
 * usuario que gestiona productos, p. ej. claves de API) que NO viene del BFF? Esas ven todo el
 * catálogo: no se parten.
 */
function hwe_scope_unpartitioned_request(): bool {
	if ( defined( 'WP_CLI' ) && WP_CLI ) {
		return true;
	}
	if ( function_exists( 'wp_doing_cron' ) && wp_doing_cron() ) {
		return true;
	}
	if ( function_exists( 'is_admin' ) && is_admin() && ! ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
		return true;
	}
	$from_bff = function_exists( 'hwe_bff_only_has_valid_secret' ) && hwe_bff_only_has_valid_secret();
	return ! $from_bff && function_exists( 'current_user_can' ) && current_user_can( 'edit_products' );
}

/** ¿Hay que partir el catálogo en esta petición? */
function hwe_scope_catalog_active(): bool {
	// La opción primero: sin catálogo con ámbito no se consulta nada más (ni capacidades).
	if ( ! function_exists( 'get_option' ) || ! get_option( HWE_SCOPE_CATALOG_OPTION, false ) ) {
		return false;
	}
	return ! hwe_scope_unpartitioned_request();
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

/** Condición de `meta_query` para el ámbito de la petición (términos). */
function hwe_scope_catalog_clause(): array {
	$scope = hwe_request_scope();
	return '' === $scope
		? array( 'key' => HWE_SCOPE_CATALOG_META, 'compare' => 'NOT EXISTS' )
		: array( 'key' => HWE_SCOPE_CATALOG_META, 'value' => $scope, 'compare' => '=' );
}

/**
 * Añade una condición a un `meta_query` sin que una `relation => OR` existente la convierta en
 * opcional: lo anterior y la condición van en un grupo AND.
 *
 * @param mixed $meta_query
 */
function hwe_scope_and_meta_query( $meta_query, array $clause ): array {
	if ( ! is_array( $meta_query ) || empty( $meta_query ) ) {
		return array( $clause );
	}
	return array( 'relation' => 'AND', $meta_query, $clause );
}

/** ¿Puede la consulta devolver productos o variaciones? */
function hwe_scope_query_reaches_products( $query ): bool {
	$vars = is_object( $query ) && isset( $query->query_vars ) && is_array( $query->query_vars ) ? $query->query_vars : array();
	$type = $vars['post_type'] ?? '';
	$list = is_array( $type ) ? $type : array( $type );
	return (bool) array_intersect( array( 'product', 'product_variation', 'any' ), $list );
}

/**
 * ¿Se parte esta consulta? Todas las de productos salvo:
 * - las de los hijos de un producto (`post_parent`): su visibilidad la decide el padre, y así se
 *   calcula la caché común de WooCommerce `wc_product_children_*`;
 * - las que piden quedar sin partir (`hwe_scope_unpartitioned => true`): cálculos internos cuyo
 *   resultado se guarda en una caché común a todos los ámbitos.
 */
function hwe_scope_partitions_query( $query ): bool {
	if ( ! hwe_scope_catalog_active() || ! hwe_scope_query_reaches_products( $query ) ) {
		return false;
	}
	if ( $query->get( 'hwe_scope_unpartitioned' ) ) {
		return false;
	}
	$parent = $query->get( 'post_parent' );
	return '' === $parent || null === $parent;
}

/**
 * Marca como internas (`hwe_scope_unpartitioned`) las consultas de WooCommerce cuyo resultado va
 * a una caché común a todos los ámbitos: los ids de destacados (`get_featured_product_ids()`,
 * transitorio `wc_featured_products`: `fields => 'id=>parent'` y `tax_query` de
 * `product_visibility`). Quien la consume (`post__in` con esos ids) se parte después.
 */
function hwe_scope_mark_internal_queries( $query ): void {
	if ( ! is_object( $query ) || ! method_exists( $query, 'get' ) || 'id=>parent' !== $query->get( 'fields' ) ) {
		return;
	}
	$tax = $query->get( 'tax_query' );
	foreach ( is_array( $tax ) ? $tax : array() as $clause ) {
		if ( is_array( $clause ) && 'product_visibility' === ( $clause['taxonomy'] ?? '' ) ) {
			$query->set( 'hwe_scope_unpartitioned', true );
			return;
		}
	}
}

/**
 * Productos (y sus variaciones) que la partición deja fuera de `$scope`: para el principal, los
 * de cualquier tienda; para una tienda, los suyos van en `post__in`. Una consulta por petición.
 *
 * @return array{in: int[]|null, not_in: int[]}
 */
function hwe_scope_partition_ids( string $scope ): array {
	static $cache = array();
	if ( isset( $cache[ $scope ] ) ) {
		return $cache[ $scope ];
	}
	global $wpdb;
	$meta = HWE_SCOPE_CATALOG_META;
	$sql  = "SELECT p.ID FROM {$wpdb->posts} p INNER JOIN {$wpdb->postmeta} m
		ON m.post_id = (CASE WHEN p.post_type = 'product_variation' THEN p.post_parent ELSE p.ID END)
		AND m.meta_key = '{$meta}'
		WHERE p.post_type IN ('product', 'product_variation')";
	$ids = '' === $scope
		? $wpdb->get_col( $sql . " AND m.meta_value <> ''" )
		: $wpdb->get_col( $wpdb->prepare( $sql . ' AND m.meta_value = %s', $scope ) );
	$ids = array_values( array_unique( array_map( 'intval', (array) $ids ) ) );
	return $cache[ $scope ] = '' === $scope
		? array( 'in' => null, 'not_in' => $ids )
		: array( 'in' => $ids, 'not_in' => array() );
}

/**
 * Marca los listados de productos que hay que partir. Con filtros, la partición va en las
 * cláusulas SQL (`hwe_scope_catalog_clauses`). `get_posts()` lleva `suppress_filters` y
 * `posts_clauses` no corre: esas se parten por ids (`post__in` / `post__not_in`).
 */
function hwe_scope_catalog_posts( $query ): void {
	if ( ! hwe_scope_partitions_query( $query ) ) {
		return;
	}
	$scope = hwe_request_scope();
	if ( ! $query->get( 'suppress_filters' ) ) {
		$query->set( 'hwe_scope_partition', '' === $scope ? '@main' : $scope );
		return;
	}
	$ids = hwe_scope_partition_ids( $scope );
	if ( null !== $ids['in'] ) {
		$current = $query->get( 'post__in' );
		$allowed = is_array( $current ) && ! empty( $current )
			? array_values( array_intersect( array_map( 'intval', $current ), $ids['in'] ) )
			: $ids['in'];
		$query->set( 'post__in', empty( $allowed ) ? array( 0 ) : $allowed );
	}
	if ( ! empty( $ids['not_in'] ) ) {
		// `WP_Query` ignora `post__not_in` cuando hay `post__in`: también se resta de este.
		$in = $query->get( 'post__in' );
		if ( is_array( $in ) && ! empty( $in ) ) {
			$left = array_values( array_diff( array_map( 'intval', $in ), $ids['not_in'] ) );
			$query->set( 'post__in', empty( $left ) ? array( 0 ) : $left );
		}
		$current = $query->get( 'post__not_in' );
		$query->set( 'post__not_in', array_values( array_unique( array_merge( is_array( $current ) ? array_map( 'intval', $current ) : array(), $ids['not_in'] ) ) ) );
	}
}

/**
 * Parte la consulta por el ámbito del PRODUCTO: el de la variación es el de su padre. Va en las
 * cláusulas SQL (no en `meta_query`) para no depender de su `relation`.
 *
 * @param array<string,string> $clauses
 * @return array<string,string>
 */
function hwe_scope_catalog_clauses( $clauses, $query = null ) {
	if ( ! is_array( $clauses ) || ! is_object( $query ) ) {
		return $clauses;
	}
	$scope = (string) $query->get( 'hwe_scope_partition' );
	if ( '' === $scope ) {
		return $clauses;
	}
	global $wpdb;
	$posts = $wpdb->posts;
	$clauses['join'] = ( $clauses['join'] ?? '' ) . " LEFT JOIN {$wpdb->postmeta} hwe_scope_pm
		ON hwe_scope_pm.post_id = (CASE WHEN {$posts}.post_type = 'product_variation' THEN {$posts}.post_parent ELSE {$posts}.ID END)
		AND hwe_scope_pm.meta_key = '" . HWE_SCOPE_CATALOG_META . "'";
	$clauses['where'] = ( $clauses['where'] ?? '' ) . ( '@main' === $scope
		? ' AND hwe_scope_pm.meta_id IS NULL'
		: $wpdb->prepare( ' AND hwe_scope_pm.meta_value = %s', $scope ) );
	return $clauses;
}

/** Parte los listados de categorías de producto por ámbito. */
function hwe_scope_catalog_terms( $query ): void {
	if ( ! hwe_scope_catalog_active() || ! is_object( $query ) || ! isset( $query->query_vars ) ) {
		return;
	}
	$taxonomy = (array) ( $query->query_vars['taxonomy'] ?? array() );
	if ( ! array_intersect( HWE_SCOPE_TAXONOMIES, $taxonomy ) ) {
		return;
	}
	// Los términos DE un producto (`get_the_terms` → `wp_get_object_terms`) no se parten: su
	// resultado va a la caché de objetos común (`<taxonomía>_relationships`, Redis) y la
	// visibilidad la decide el producto.
	if ( ! empty( $query->query_vars['object_ids'] ) ) {
		return;
	}
	$query->query_vars['meta_query'] = hwe_scope_and_meta_query( $query->query_vars['meta_query'] ?? array(), hwe_scope_catalog_clause() );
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
	if ( preg_match( '#^/wp/v2/(product_cat|product_tag|product_brand)/(\d+)$#', $route, $m ) && hwe_scope_of_term( (int) $m[2] ) !== hwe_request_scope() ) {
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
	if ( 'term' === $kind && in_array( $type, HWE_SCOPE_TAXONOMIES, true ) ) {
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
	add_action( 'pre_get_posts', 'hwe_scope_mark_internal_queries', 5, 1 );
	add_action( 'pre_get_posts', 'hwe_scope_catalog_posts', 20, 1 );
	add_filter( 'posts_clauses', 'hwe_scope_catalog_clauses', 20, 2 );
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

// ── Panel: el ámbito de una categoría, etiqueta o marca ───────────────────────

function hwe_scope_term_field_add(): void {
	wp_nonce_field( 'hwe_scope_term', 'hwe_scope_term_nonce' );
	echo '<div class="form-field"><label for="hwe_scope">Tienda (ámbito)</label>';
	echo '<input type="text" name="hwe_scope" id="hwe_scope" pattern="[a-z][a-z0-9-]{0,39}">';
	echo '<p>Vacío: tienda principal. Si no, el identificador de la tienda (`HWE_HOSTS`).</p></div>';
}

function hwe_scope_term_field_edit( $term ): void {
	$value = is_object( $term ) ? hwe_scope_of_term( (int) $term->term_id ) : '';
	echo '<tr class="form-field"><th scope="row"><label for="hwe_scope">Tienda (ámbito)</label></th><td>';
	wp_nonce_field( 'hwe_scope_term', 'hwe_scope_term_nonce' );
	echo '<input type="text" name="hwe_scope" id="hwe_scope" value="' . esc_attr( $value ) . '" pattern="[a-z][a-z0-9-]{0,39}">';
	echo '<p class="description">Vacío: tienda principal.</p></td></tr>';
}

function hwe_scope_term_save( int $term_id ): void {
	if ( ! isset( $_POST['hwe_scope_term_nonce'] ) || ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['hwe_scope_term_nonce'] ) ), 'hwe_scope_term' ) ) {
		return;
	}
	if ( ! current_user_can( 'manage_product_terms' ) ) {
		return;
	}
	$scope = isset( $_POST['hwe_scope'] ) ? sanitize_text_field( wp_unslash( $_POST['hwe_scope'] ) ) : '';
	if ( '' === $scope ) {
		delete_term_meta( $term_id, HWE_SCOPE_CATALOG_META );
	} elseif ( hwe_scope_is_valid_id( $scope ) ) {
		update_term_meta( $term_id, HWE_SCOPE_CATALOG_META, $scope );
	}
}

if ( function_exists( 'add_action' ) ) {
	foreach ( HWE_SCOPE_TAXONOMIES as $hwe_scope_taxonomy ) {
		add_action( "{$hwe_scope_taxonomy}_add_form_fields", 'hwe_scope_term_field_add' );
		add_action( "{$hwe_scope_taxonomy}_edit_form_fields", 'hwe_scope_term_field_edit' );
		add_action( "created_{$hwe_scope_taxonomy}", 'hwe_scope_term_save' );
		add_action( "edited_{$hwe_scope_taxonomy}", 'hwe_scope_term_save' );
	}
	unset( $hwe_scope_taxonomy );
}
