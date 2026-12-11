<?php
/**
 * Visibilidad OCULTA de lo que exige acceso (`hwe-access.php`).
 */

defined( 'ABSPATH' ) || exit;

/**
 * Usuario cuya vista se aplica: el de la sesión (JWT del cliente). Una petición autenticada con
 * las claves de la API de WooCommerce (`ck_…`, p. ej. el BFF leyendo `wc/v3`) es del dueño de
 * las claves, no del visitante: se evalúa como anónima.
 */
function hwe_access_current_user(): int {
	$basic = isset( $_SERVER['PHP_AUTH_USER'] ) ? (string) $_SERVER['PHP_AUTH_USER'] : ''; // phpcs:ignore WordPress.Security.ValidatedSanitizedInput
	if ( '' === $basic && isset( $_SERVER['HTTP_AUTHORIZATION'] ) && 0 === stripos( (string) $_SERVER['HTTP_AUTHORIZATION'], 'Basic ' ) ) { // phpcs:ignore WordPress.Security.ValidatedSanitizedInput
		$decoded = base64_decode( substr( (string) $_SERVER['HTTP_AUTHORIZATION'], 6 ), true ); // phpcs:ignore
		$basic   = is_string( $decoded ) ? (string) strtok( $decoded, ':' ) : '';
	}
	$key = isset( $_GET['consumer_key'] ) ? (string) $_GET['consumer_key'] : ''; // phpcs:ignore WordPress.Security
	if ( 0 === strpos( $basic, 'ck_' ) || 0 === strpos( $key, 'ck_' ) ) {
		// El BFF puede nombrar al cliente de la sesión (`X-HWE-Access-User`, lista de deseos o
		// «volver a pedir» en una tienda con acceso), y solo se le cree con el secreto interno.
		$named = isset( $_SERVER['HTTP_X_HWE_ACCESS_USER'] ) ? (string) $_SERVER['HTTP_X_HWE_ACCESS_USER'] : ''; // phpcs:ignore WordPress.Security.ValidatedSanitizedInput
		if ( preg_match( '/^[1-9]\d{0,19}$/', $named ) && function_exists( 'hwe_bff_only_has_valid_secret' ) && hwe_bff_only_has_valid_secret() ) {
			return (int) $named;
		}
		return 0;
	}
	return (int) get_current_user_id();
}

/** ¿Hay que aplicar el acceso en esta petición? */
function hwe_access_active(): bool {
	// La opción primero: sin requisitos de acceso no se consulta nada más (ni capacidades).
	if ( ! get_option( HWE_ACCESS_IN_USE_OPTION, false ) ) {
		return false;
	}
	// Panel, WP-CLI, cron e integraciones que gestionan productos (fuera del BFF): lo ven todo.
	return ! ( function_exists( 'hwe_scope_unpartitioned_request' ) && hwe_scope_unpartitioned_request() );
}

/** Ámbito de catálogo de un producto ('' = principal). */
function hwe_access_product_scope( int $product_id ): string {
	return function_exists( 'hwe_scope_of_product' ) ? hwe_scope_of_product( $product_id ) : '';
}

/** Categorías de un producto (con ancestros), para heredar su requisito. */
function hwe_access_product_terms( int $product_id ): array {
	$ids = function_exists( 'wp_get_post_terms' ) ? wp_get_post_terms( $product_id, 'product_cat', array( 'fields' => 'ids' ) ) : array();
	$ids = is_array( $ids ) ? array_map( 'intval', $ids ) : array();
	$all = $ids;
	foreach ( $ids as $term_id ) {
		$ancestors = function_exists( 'get_ancestors' ) ? get_ancestors( $term_id, 'product_cat', 'taxonomy' ) : array();
		$all       = array_merge( $all, array_map( 'intval', (array) $ancestors ) );
	}
	return array_values( array_unique( $all ) );
}

/** Requisito propio de una meta (`session`, `grant` o ''). */
function hwe_access_meta_requirement( string $value ): string {
	return in_array( $value, array( 'session', 'grant' ), true ) ? $value : '';
}

/** Requisito efectivo de un producto: el más exigente de su tienda, él y sus categorías. */
function hwe_access_product_requirement( int $product_id ): string {
	if ( $product_id <= 0 ) {
		return '';
	}
	$parent = function_exists( 'wp_get_post_parent_id' ) ? (int) wp_get_post_parent_id( $product_id ) : 0;
	$id     = $parent > 0 ? $parent : $product_id;
	$best   = '';
	$config = hwe_access_scope_config( hwe_access_product_scope( $id ) );
	$candidates = array( null !== $config ? $config['requirement'] : '' );
	$candidates[] = hwe_access_meta_requirement( (string) get_post_meta( $id, HWE_ACCESS_META, true ) );
	foreach ( hwe_access_product_terms( $id ) as $term_id ) {
		$candidates[] = hwe_access_meta_requirement( (string) get_term_meta( $term_id, HWE_ACCESS_META, true ) );
	}
	foreach ( $candidates as $requirement ) {
		if ( hwe_access_rank( $requirement ) > hwe_access_rank( $best ) ) {
			$best = $requirement;
		}
	}
	return $best;
}

/** ¿Cumple el usuario un requisito del ámbito? */
function hwe_access_meets( string $requirement, int $user_id, string $scope ): bool {
	if ( '' === $requirement ) {
		return true;
	}
	if ( $user_id <= 0 ) {
		return false;
	}
	return 'session' === $requirement || hwe_access_has_grant( $user_id, $scope );
}

/** ¿Puede el usuario de la petición ver (y comprar) el producto? */
function hwe_access_can_view_product( int $product_id, ?int $user_id = null ): bool {
	if ( ! hwe_access_active() ) {
		return true;
	}
	$user_id = null === $user_id ? hwe_access_current_user() : $user_id;
	$parent  = function_exists( 'wp_get_post_parent_id' ) ? (int) wp_get_post_parent_id( $product_id ) : 0;
	$id      = $parent > 0 ? $parent : $product_id;
	return hwe_access_meets( hwe_access_product_requirement( $id ), $user_id, hwe_access_product_scope( $id ) );
}

/** Motivo estable de un bloqueo (`access_session_required` | `access_grant_required`). */
function hwe_access_lock_reason( int $product_id ): string {
	return hwe_access_current_user() > 0 && 'grant' === hwe_access_product_requirement( $product_id )
		? 'access_grant_required'
		: 'access_session_required';
}

/** ¿Puede el usuario ver la categoría? (su requisito y el de su tienda) */
function hwe_access_can_view_term( int $term_id, ?int $user_id = null ): bool {
	if ( ! hwe_access_active() ) {
		return true;
	}
	$user_id = null === $user_id ? hwe_access_current_user() : $user_id;
	$scope   = function_exists( 'hwe_scope_of_term' ) ? hwe_scope_of_term( $term_id ) : '';
	$config  = hwe_access_scope_config( $scope );
	$req     = hwe_access_meta_requirement( (string) get_term_meta( $term_id, HWE_ACCESS_META, true ) );
	// Una subcategoría hereda el requisito de sus ancestros.
	$ancestors = function_exists( 'get_ancestors' ) ? (array) get_ancestors( $term_id, 'product_cat', 'taxonomy' ) : array();
	foreach ( $ancestors as $ancestor ) {
		$inherited = hwe_access_meta_requirement( (string) get_term_meta( (int) $ancestor, HWE_ACCESS_META, true ) );
		if ( hwe_access_rank( $inherited ) > hwe_access_rank( $req ) ) {
			$req = $inherited;
		}
	}
	if ( null !== $config && hwe_access_rank( $config['requirement'] ) > hwe_access_rank( $req ) ) {
		$req = $config['requirement'];
	}
	return hwe_access_meets( $req, $user_id, $scope );
}

/**
 * Ids de los productos que el usuario de la petición NO puede ver. Se calculan una vez por
 * petición con SQL directo (sin `WP_Query`, que volvería a pasar por estos filtros).
 *
 * @return list<int>
 */
function hwe_access_hidden_product_ids(): array {
	if ( ! hwe_access_active() ) {
		return array();
	}
	$user = hwe_access_current_user();
	$key  = 'u' . $user;
	if ( isset( $GLOBALS['hwe_access_hidden'][ $key ] ) ) {
		return $GLOBALS['hwe_access_hidden'][ $key ];
	}
	global $wpdb;
	$scopes = array_keys( array_filter( (array) get_option( HWE_ACCESS_SCOPES_OPTION, array() ) ) );
	$sql    = "SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_hwe_access'";
	if ( ! empty( $scopes ) ) {
		$in   = implode( ',', array_fill( 0, count( $scopes ), '%s' ) );
		$sql .= $wpdb->prepare( " UNION SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_hwe_scope' AND meta_value IN ({$in})", ...$scopes ); // phpcs:ignore
	}
	// Productos de una categoría con requisito o de cualquiera de sus descendientes.
	$terms = hwe_access_restricted_term_tree();
	if ( ! empty( $terms ) ) {
		$sql .= " UNION SELECT tr.object_id FROM {$wpdb->term_relationships} tr
			JOIN {$wpdb->term_taxonomy} tt ON tt.term_taxonomy_id = tr.term_taxonomy_id
			WHERE tt.term_id IN (" . implode( ',', $terms ) . ')';
	}
	$candidates = array_map( 'intval', (array) $wpdb->get_col( $sql ) ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
	$hidden     = array_values( array_filter( array_unique( $candidates ), static fn ( int $id ) => ! hwe_access_can_view_product( $id, $user ) ) );
	$GLOBALS['hwe_access_hidden'][ $key ] = $hidden;
	return $hidden;
}

/**
 * Términos con requisito de acceso o de ámbito y todos sus descendientes (una subcategoría
 * hereda el requisito). Una vez por petición.
 *
 * @return list<int>
 */
function hwe_access_restricted_term_tree(): array {
	if ( isset( $GLOBALS['hwe_access_term_tree'] ) ) {
		return $GLOBALS['hwe_access_term_tree'];
	}
	// Sin la opción `product_cat_children`, get_term_children() consulta todos los términos, que
	// vuelven a pasar por el filtro de términos y por aquí: mientras se calcula, sin árbol.
	static $building = false;
	if ( $building ) {
		return array();
	}
	$building = true;
	global $wpdb;
	$ids = array_map( 'intval', (array) $wpdb->get_col( "SELECT term_id FROM {$wpdb->termmeta} WHERE meta_key IN ('_hwe_access', '_hwe_scope')" ) );
	$all = $ids;
	foreach ( $ids as $term_id ) {
		$children = function_exists( 'get_term_children' ) ? get_term_children( $term_id, 'product_cat' ) : array();
		if ( is_array( $children ) ) {
			$all = array_merge( $all, array_map( 'intval', $children ) );
		}
	}
	$building                        = false;
	$GLOBALS['hwe_access_term_tree'] = array_values( array_unique( $all ) );
	return $GLOBALS['hwe_access_term_tree'];
}

/** Ids de las categorías que el usuario de la petición NO puede ver (con las subcategorías). */
function hwe_access_hidden_term_ids(): array {
	if ( ! hwe_access_active() ) {
		return array();
	}
	$ids = hwe_access_restricted_term_tree();
	return array_values( array_filter( array_unique( $ids ), static fn ( int $id ) => ! hwe_access_can_view_term( $id ) ) );
}

/**
 * Quita `$ids` de lo que devuelve una consulta: los añade a `post__not_in` y, como `WP_Query`
 * ignora `post__not_in` cuando hay `post__in`, también los resta del propio `post__in` (si no
 * queda ninguno, `[0]`: nada).
 *
 * @param list<int> $ids
 */
function hwe_access_exclude_posts( $query, array $ids ): void {
	if ( empty( $ids ) ) {
		return;
	}
	$in = $query->get( 'post__in' );
	if ( is_array( $in ) && ! empty( $in ) ) {
		$left = array_values( array_diff( array_map( 'intval', $in ), $ids ) );
		$query->set( 'post__in', empty( $left ) ? array( 0 ) : $left );
	}
	$current = $query->get( 'post__not_in' );
	$query->set( 'post__not_in', array_values( array_unique( array_merge( is_array( $current ) ? array_map( 'intval', $current ) : array(), $ids ) ) ) );
}

/**
 * Adjuntos que la petición no puede ver: los de la carpeta restringida y los de un producto de
 * otro ámbito o sin acceso. Una vez por petición.
 *
 * @return list<int>
 */
function hwe_access_hidden_attachment_ids(): array {
	$any = hwe_access_active() || ( function_exists( 'hwe_scope_catalog_active' ) && hwe_scope_catalog_active() );
	if ( ! $any ) {
		return array();
	}
	$key = ( function_exists( 'hwe_request_scope' ) ? hwe_request_scope() : '' ) . '|u' . hwe_access_current_user();
	if ( isset( $GLOBALS['hwe_access_hidden_media'][ $key ] ) ) {
		return $GLOBALS['hwe_access_hidden_media'][ $key ];
	}
	global $wpdb;
	$sql = "SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_wp_attached_file' AND meta_value LIKE '" . HWE_ACCESS_RESTRICTED_UPLOADS . "/%'
		UNION SELECT a.ID FROM {$wpdb->posts} a INNER JOIN {$wpdb->postmeta} m
			ON m.post_id = a.post_parent AND m.meta_key IN ('_hwe_scope', '" . HWE_ACCESS_META . "')
			WHERE a.post_type = 'attachment'";
	$hidden_products = hwe_access_hidden_product_ids();
	if ( ! empty( $hidden_products ) ) {
		$sql .= " UNION SELECT ID FROM {$wpdb->posts} WHERE post_type = 'attachment' AND post_parent IN (" . implode( ',', array_map( 'intval', $hidden_products ) ) . ')';
	}
	$candidates = array_unique( array_map( 'intval', (array) $wpdb->get_col( $sql ) ) ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
	$hidden     = array_values( array_filter( $candidates, static fn ( int $id ) => ! hwe_access_attachment_visible( $id ) ) );
	$GLOBALS['hwe_access_hidden_media'][ $key ] = $hidden;
	return $hidden;
}

/**
 * Medios: lo que no se ve sale de la CONSULTA (`wp/v2/media`, búsqueda de medios), no solo de
 * la respuesta, que con `_fields` puede no traer el `id`.
 */
function hwe_access_filter_attachments( $query ): void {
	if ( ! is_object( $query ) || ! method_exists( $query, 'get' ) ) {
		return;
	}
	$type = $query->get( 'post_type' );
	$list = is_array( $type ) ? $type : array( $type );
	if ( ! array_intersect( array( 'attachment', 'any' ), $list ) ) {
		return;
	}
	hwe_access_exclude_posts( $query, hwe_access_hidden_attachment_ids() );
}

// ── Comentarios y reseñas ───────────────────────────────────────────────────

/** ¿Se filtran los comentarios en esta petición? (catálogo por ámbito o acceso) */
function hwe_access_comments_active(): bool {
	return hwe_access_active() || ( function_exists( 'hwe_scope_catalog_active' ) && hwe_scope_catalog_active() );
}

/**
 * Comentarios y reseñas (`wp/v2/comments?type=review`, `?post=`, con `_fields`): las de un
 * producto de otro ámbito o que el visitante no puede ver salen de la CONSULTA
 * (`hwe_access_comment_clauses`). `WP_Comment_Query` cachea por sus variables de consulta, no por
 * el SQL: `cache_domain` (que entra en la clave y no toca el SQL) lleva el ámbito y el cliente.
 */
function hwe_access_filter_comment_query( $query ): void {
	if ( ! is_object( $query ) || ! isset( $query->query_vars ) || ! hwe_access_comments_active() ) {
		return;
	}
	$scope  = function_exists( 'hwe_request_scope' ) ? hwe_request_scope() : '';
	$domain = (string) ( $query->query_vars['cache_domain'] ?? '' );
	$query->query_vars['cache_domain']      = ( '' !== $domain ? $domain : 'core' ) . ':hwe-' . ( '' !== $scope ? $scope : 'main' ) . '-u' . hwe_access_current_user();
	$query->query_vars['hwe_access_filter'] = true;
}

/**
 * SQL de la partición de comentarios: los de un producto solo si el producto es del ámbito de la
 * petición, y nunca los de un producto oculto. Los de entradas y páginas no se tocan.
 *
 * @param array<string,string> $clauses
 * @return array<string,string>
 */
function hwe_access_comment_clauses( $clauses, $query = null ) {
	if ( ! is_array( $clauses ) || ! is_object( $query ) || empty( $query->query_vars['hwe_access_filter'] ) ) {
		return $clauses;
	}
	global $wpdb;
	$comments = $wpdb->comments;
	// Las condiciones se añaden con `AND`: con un `where` vacío, se antepone una verdadera.
	if ( '' === trim( (string) ( $clauses['where'] ?? '' ) ) ) {
		$clauses['where'] = '1=1';
	}
	if ( function_exists( 'hwe_scope_catalog_active' ) && hwe_scope_catalog_active() ) {
		$scope = function_exists( 'hwe_request_scope' ) ? hwe_request_scope() : '';
		$clauses['join'] = ( $clauses['join'] ?? '' ) . " LEFT JOIN {$wpdb->posts} hwe_cp ON hwe_cp.ID = {$comments}.comment_post_ID
			LEFT JOIN {$wpdb->postmeta} hwe_cpm ON hwe_cpm.post_id = (CASE WHEN hwe_cp.post_type = 'product_variation' THEN hwe_cp.post_parent ELSE hwe_cp.ID END)
				AND hwe_cpm.meta_key = '_hwe_scope'";
		$owned = '' === $scope ? 'hwe_cpm.meta_id IS NULL' : $wpdb->prepare( 'hwe_cpm.meta_value = %s', $scope );
		$clauses['where'] = ( $clauses['where'] ?? '' ) . " AND (hwe_cp.ID IS NULL OR hwe_cp.post_type NOT IN ('product', 'product_variation') OR {$owned})";
	}
	$hidden = hwe_access_hidden_product_ids();
	if ( ! empty( $hidden ) ) {
		$clauses['where'] = ( $clauses['where'] ?? '' ) . " AND {$comments}.comment_post_ID NOT IN (" . implode( ',', array_map( 'intval', $hidden ) ) . ')';
	}
	return $clauses;
}

// ── Listados ────────────────────────────────────────────────────────────────

function hwe_access_filter_posts( $query ): void {
	// Las mismas consultas que parte el catálogo, también las de `get_posts()` (`post__not_in`
	// no depende de filtros): no las de los hijos de un producto (las decide el padre) ni las
	// que piden quedar sin partir (`hwe_scope_unpartitioned`, cachés comunes).
	if ( ! hwe_access_active() || ! function_exists( 'hwe_scope_query_reaches_products' ) || ! hwe_scope_query_reaches_products( $query ) ) {
		return;
	}
	if ( $query->get( 'hwe_scope_unpartitioned' ) || ! in_array( $query->get( 'post_parent' ), array( '', null ), true ) ) {
		return;
	}
	$hidden = hwe_access_hidden_product_ids();
	if ( empty( $hidden ) ) {
		return;
	}
	// También del propio `post__in` (`?include=`, ofertas de la Store API, `wc_get_products`).
	hwe_access_exclude_posts( $query, $hidden );
	// Las variaciones de un producto oculto, también.
	$parents = $query->get( 'post_parent__not_in' );
	$query->set( 'post_parent__not_in', array_values( array_unique( array_merge( is_array( $parents ) ? $parents : array(), $hidden ) ) ) );
}

function hwe_access_filter_terms( $query ): void {
	if ( ! hwe_access_active() || ! is_object( $query ) || ! isset( $query->query_vars ) ) {
		return;
	}
	$taxonomy = (array) ( $query->query_vars['taxonomy'] ?? array() );
	if ( ! array_intersect( array( 'product_cat', 'product_tag', 'product_brand' ), $taxonomy ) ) {
		return;
	}
	// Los términos DE un producto (`get_the_terms`) no: su resultado va a la caché de objetos
	// común y la visibilidad la decide el producto.
	if ( ! empty( $query->query_vars['object_ids'] ) ) {
		return;
	}
	$hidden = hwe_access_hidden_term_ids();
	$include = $query->query_vars['include'] ?? array();
	$include = is_string( $include ) ? wp_parse_id_list( $include ) : (array) $include;
	if ( ! empty( $hidden ) && ! empty( $include ) ) {
		// `include` manda sobre `exclude` en WP_Term_Query: se resta del propio `include`.
		$left = array_values( array_diff( array_map( 'intval', $include ), $hidden ) );
		$query->query_vars['include'] = empty( $left ) ? array( 0 ) : $left;
	}
	if ( ! empty( $hidden ) ) {
		$current = (array) ( $query->query_vars['exclude'] ?? array() );
		$query->query_vars['exclude'] = array_values( array_unique( array_merge( array_map( 'intval', $current ), $hidden ) ) );
	}
}

// ── Lecturas sueltas ────────────────────────────────────────────────────────

/**
 * @param mixed $result
 * @param mixed $server
 * @param mixed $request
 * @return mixed
 */
function hwe_access_guard( $result, $server = null, $request = null ) {
	if ( null !== $result || ! is_object( $request ) || ! method_exists( $request, 'get_route' ) ) {
		return $result;
	}
	$route = hwe_rest_route( $request );
	// Un medio suelto (`wp/v2/media/<id>`, también con `_fields`): catálogo por ámbito o acceso.
	if ( preg_match( '#^/wp/v2/media/(\d+)$#', $route, $m ) && ! hwe_access_attachment_visible( (int) $m[1] ) ) {
		return new WP_Error( 'hwe_access_not_found', 'No encontrado.', array( 'status' => 404 ) );
	}
	// Un comentario o una reseña sueltos (`wp/v2/comments/<id>`): los de un producto que no se ve.
	if ( preg_match( '#^/wp/v2/comments/(\d+)$#', $route, $m ) && hwe_access_comments_active() && function_exists( 'get_comment' ) ) {
		$comment = get_comment( (int) $m[1] );
		if ( is_object( $comment ) && ! hwe_access_product_public( (int) $comment->comment_post_ID ) ) {
			return new WP_Error( 'hwe_access_not_found', 'No encontrado.', array( 'status' => 404 ) );
		}
	}
	// Los términos de un producto (`wp/v2/product_cat?post=<id>`, etiquetas y marcas): si el
	// producto no se ve, 404. Se decide aquí, antes de la consulta de términos, para no partir ni
	// escribir la caché común de relaciones (`<taxonomía>_relationships`).
	if ( preg_match( '#^/wp/v2/(product_cat|product_tag|product_brand)$#', $route ) && method_exists( $request, 'get_param' ) ) {
		$post = $request->get_param( 'post' );
		$ids  = is_array( $post ) ? $post : ( null === $post || '' === $post ? array() : explode( ',', (string) $post ) );
		foreach ( $ids as $id ) {
			if ( (int) $id > 0 && ! hwe_access_product_public( (int) $id ) ) {
				return new WP_Error( 'hwe_access_not_found', 'No encontrado.', array( 'status' => 404 ) );
			}
		}
	}
	if ( ! hwe_access_active() ) {
		return $result;
	}
	$product = function_exists( 'hwe_scope_route_product_id' ) ? hwe_scope_route_product_id( $route ) : 0;
	if ( $product > 0 && ! hwe_access_can_view_product( $product ) ) {
		return new WP_Error( 'hwe_access_not_found', 'No encontrado.', array( 'status' => 404 ) );
	}
	if ( preg_match( '#^/wp/v2/(product_cat|product_tag|product_brand)/(\d+)$#', $route, $m ) && ! hwe_access_can_view_term( (int) $m[2] ) ) {
		return new WP_Error( 'hwe_access_not_found', 'No encontrado.', array( 'status' => 404 ) );
	}
	return $result;
}

/**
 * GraphQL: lo que no se puede ver es un nodo privado.
 *
 * @param mixed $is_private
 * @param mixed $model_name
 * @param mixed $data
 * @return mixed
 */
function hwe_access_graphql_private( $is_private, $model_name = '', $data = null ) {
	if ( true === $is_private || ! hwe_access_active() || ! function_exists( 'hwe_scope_model_object_id' ) ) {
		return $is_private;
	}
	list( $kind, $id, $type ) = hwe_scope_model_object_id( $data );
	if ( 'term' === $kind && in_array( $type, array( 'product_cat', 'product_tag', 'product_brand' ), true ) ) {
		return hwe_access_can_view_term( $id ) ? $is_private : true;
	}
	if ( 'post' === $kind && $id > 0 ) {
		$post_type = '' !== $type ? $type : (string) get_post_type( $id );
		if ( in_array( $post_type, array( 'product', 'product_variation' ), true ) && ! hwe_access_can_view_product( $id ) ) {
			return true;
		}
		if ( 'attachment' === $post_type && ! hwe_access_attachment_visible( $id ) ) {
			return true;
		}
	}
	return $is_private;
}

// ── Compra ──────────────────────────────────────────────────────────────────

/**
 * No se añade al carrito lo que no se puede ver; motivo estable en el código del error.
 *
 * @param mixed $product
 */
function hwe_access_validate_add_to_cart( $product ): void {
	$id = is_object( $product ) && method_exists( $product, 'get_id' ) ? (int) $product->get_id() : 0;
	if ( $id <= 0 || hwe_access_can_view_product( $id ) ) {
		return;
	}
	$reason = hwe_access_lock_reason( $id );
	if ( class_exists( '\Automattic\WooCommerce\StoreApi\Exceptions\RouteException' ) ) {
		throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException( $reason, 'Este producto exige acceso autorizado.', 403 );
	}
	throw new \RuntimeException( $reason );
}

/**
 * Al cargar el carrito, se retiran las líneas que el cliente ya no puede ver (concesión
 * revocada, sesión cerrada).
 *
 * @param mixed $cart
 */
function hwe_access_clean_cart( $cart ): void {
	if ( ! hwe_access_active() || ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) ) {
		return;
	}
	foreach ( (array) $cart->get_cart() as $key => $item ) {
		$id = (int) ( $item['product_id'] ?? 0 );
		if ( $id > 0 && ! hwe_access_can_view_product( $id ) && method_exists( $cart, 'remove_cart_item' ) ) {
			$cart->remove_cart_item( $key );
		}
	}
}

// ── Otras vías públicas ─────────────────────────────────────────────────────

/** Carpeta de subidas de los medios restringidos (P9). */
const HWE_ACCESS_RESTRICTED_UPLOADS = 'hwe-restricted';

/** ¿Se puede ver el adjunto? (su producto padre y su carpeta) */
function hwe_access_attachment_visible( int $attachment_id ): bool {
	if ( ! hwe_access_active() && ! ( function_exists( 'hwe_scope_catalog_active' ) && hwe_scope_catalog_active() ) ) {
		return true;
	}
	$file = (string) get_post_meta( $attachment_id, '_wp_attached_file', true );
	if ( 0 === strpos( $file, HWE_ACCESS_RESTRICTED_UPLOADS . '/' ) ) {
		return false;
	}
	$parent = function_exists( 'wp_get_post_parent_id' ) ? (int) wp_get_post_parent_id( $attachment_id ) : 0;
	return $parent <= 0 || hwe_access_product_public( $parent );
}

/** ¿Ve la petición el producto? (catálogo por ámbito y acceso) */
function hwe_access_product_public( int $product_id ): bool {
	if ( 'product' !== get_post_type( $product_id ) && 'product_variation' !== get_post_type( $product_id ) ) {
		return true;
	}
	$scoped = ! function_exists( 'hwe_scope_product_visible' ) || hwe_scope_product_visible( $product_id );
	return $scoped && hwe_access_can_view_product( $product_id );
}

/** ¿Apunta un enlace interno (`/products/<slug>`, `/categories/<slug>`) a algo que no se ve? */
function hwe_access_link_hidden( string $link ): bool {
	$path = (string) wp_parse_url( $link, PHP_URL_PATH );
	if ( ! preg_match( '~/(products|categories)/([^/?#]+)~', $path, $m ) ) {
		return false;
	}
	$slug = sanitize_title( urldecode( $m[2] ) );
	if ( 'products' === $m[1] ) {
		$post = get_page_by_path( $slug, OBJECT, 'product' );
		return is_object( $post ) && ! hwe_access_product_public( (int) $post->ID );
	}
	// Sin filtros: `get_term_by` pasa por los de términos y una categoría oculta daría `false`
	// (y el banner seguiría enlazándola).
	global $wpdb;
	$term_id = (int) $wpdb->get_var(
		$wpdb->prepare(
			"SELECT t.term_id FROM {$wpdb->terms} t INNER JOIN {$wpdb->term_taxonomy} tt ON tt.term_id = t.term_id WHERE t.slug = %s AND tt.taxonomy = 'product_cat' LIMIT 1", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$slug
		)
	);
	if ( $term_id <= 0 ) {
		return false;
	}
	$scope_ok = ! function_exists( 'hwe_scope_of_term' ) || ! ( function_exists( 'hwe_scope_catalog_active' ) && hwe_scope_catalog_active() )
		|| hwe_scope_of_term( $term_id ) === hwe_request_scope();
	return ! $scope_ok || ! hwe_access_can_view_term( $term_id );
}

/** Quita, en cualquier nivel de un banner, las diapositivas que enlazan a algo que no se ve. */
function hwe_access_strip_slides( $data ) {
	if ( ! is_array( $data ) ) {
		return $data;
	}
	foreach ( $data as $key => $value ) {
		if ( 'slides' === $key && is_array( $value ) ) {
			$data[ $key ] = array_values(
				array_filter(
					$value,
					static fn ( $slide ) => ! ( is_array( $slide ) && isset( $slide['link'] ) && is_string( $slide['link'] ) && hwe_access_link_hidden( $slide['link'] ) )
				)
			);
		} elseif ( is_array( $value ) ) {
			$data[ $key ] = hwe_access_strip_slides( $value );
		}
	}
	return $data;
}

/**
 * Colecciones REST que nombran productos: se quita lo que no se ve (reseñas, comentarios,
 * medios, búsqueda, más vendidos y banners).
 *
 * @param mixed $response
 * @param mixed $handler
 * @param mixed $request
 * @return mixed
 */
function hwe_access_filter_collections( $response, $handler = null, $request = null ) {
	if ( ! is_object( $request ) || ! method_exists( $request, 'get_route' ) || ! is_object( $response ) || ! method_exists( $response, 'get_data' ) ) {
		return $response;
	}
	$any = hwe_access_active() || ( function_exists( 'hwe_scope_catalog_active' ) && hwe_scope_catalog_active() );
	if ( ! $any ) {
		return $response;
	}
	$route = hwe_rest_route( $request );
	$data  = $response->get_data();
	if ( ! is_array( $data ) ) {
		return $response;
	}
	$keep = null;
	if ( preg_match( '#^/wc/store/v1/products/reviews$#', $route ) ) {
		$keep = static fn ( $row ) => ! is_array( $row ) || hwe_access_product_public( (int) ( $row['product_id'] ?? 0 ) );
	} elseif ( preg_match( '#^/wp/v2/comments(/\d+)?$#', $route ) ) {
		$keep = static fn ( $row ) => ! is_array( $row ) || hwe_access_product_public( (int) ( $row['post'] ?? 0 ) );
	} elseif ( preg_match( '#^/wp/v2/media(/\d+)?$#', $route ) ) {
		$keep = static fn ( $row ) => ! is_array( $row ) || hwe_access_attachment_visible( (int) ( $row['id'] ?? 0 ) );
	} elseif ( '/wp/v2/search' === $route ) {
		$keep = static fn ( $row ) => ! is_array( $row ) || ! in_array( $row['subtype'] ?? '', array( 'product', 'product_variation' ), true ) || hwe_access_product_public( (int) ( $row['id'] ?? 0 ) );
	} elseif ( '/hwe/v1/best-sellers' === $route && isset( $data['items'] ) && is_array( $data['items'] ) ) {
		$data['items'] = array_values( array_filter( $data['items'], static fn ( $row ) => hwe_access_product_public( (int) ( $row['id'] ?? 0 ) ) ) );
		$response->set_data( $data );
		return $response;
	} elseif ( preg_match( '#^/hwe/v1/banners(/[a-z0-9_-]+)?$#', $route ) ) {
		$response->set_data( hwe_access_strip_slides( $data ) );
		return $response;
	}
	if ( null === $keep ) {
		return $response;
	}
	$single = isset( $data['id'] ) && ! isset( $data[0] );
	if ( $single ) {
		if ( ! $keep( $data ) ) {
			return new WP_Error( 'hwe_access_not_found', 'No encontrado.', array( 'status' => 404 ) );
		}
		return $response;
	}
	$response->set_data( array_values( array_filter( $data, $keep ) ) );
	return $response;
}

/**
 * Rutas de membresías (ficha y precios de socio): el socio solo lee lo que vería en el catálogo
 * de la tienda de la petición (ámbito y concesión). Solo quita.
 *
 * @param mixed $visible
 */
function hwe_access_memberships_visible( $visible, $product_id = 0, $user_id = 0 ): bool {
	if ( ! $visible ) {
		return false;
	}
	$product_id = (int) $product_id;
	$scoped     = ! function_exists( 'hwe_scope_product_visible' ) || hwe_scope_product_visible( $product_id );
	return $scoped && hwe_access_can_view_product( $product_id, (int) $user_id );
}

/** oEmbed: un producto que no se ve no tiene tarjeta. */
function hwe_access_oembed_post_id( $post_id ) {
	return (int) $post_id > 0 && ! hwe_access_product_public( (int) $post_id ) ? 0 : $post_id;
}

/**
 * Productos que un visitante anónimo del sitio principal no ve, sin depender de la petición
 * (los feeds se generan también por cron): los de una tienda y los que exigen acceso por sí
 * mismos, por su tienda o por una categoría (o una de sus ascendientes).
 *
 * @return list<int>
 */
function hwe_access_publicly_hidden_ids(): array {
	global $wpdb;
	$sql   = "SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key IN ('" . HWE_ACCESS_META . "', '_hwe_scope')";
	$terms = hwe_access_restricted_term_tree();
	if ( ! empty( $terms ) ) {
		$sql .= " UNION SELECT tr.object_id FROM {$wpdb->term_relationships} tr
			JOIN {$wpdb->term_taxonomy} tt ON tt.term_taxonomy_id = tr.term_taxonomy_id
			WHERE tt.term_id IN (" . implode( ',', $terms ) . ')';
	}
	$candidates = array_unique( array_map( 'intval', (array) $wpdb->get_col( $sql ) ) ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
	return array_values(
		array_filter(
			$candidates,
			static fn ( int $id ) => '' !== hwe_access_product_scope( $id ) || '' !== hwe_access_product_requirement( $id )
		)
	);
}

/**
 * Feeds de productos de WooCommerce: solo lo público del sitio principal (sin ámbito ni
 * requisito de acceso, tampoco heredado de una categoría), y sin las variaciones de lo oculto.
 *
 * @param mixed $args
 * @return mixed
 */
function hwe_access_feed_args( $args ) {
	if ( ! is_array( $args ) ) {
		return $args;
	}
	$meta_query   = isset( $args['meta_query'] ) && is_array( $args['meta_query'] ) ? $args['meta_query'] : array();
	$meta_query[] = array( 'key' => '_hwe_scope', 'compare' => 'NOT EXISTS' );
	$meta_query[] = array( 'key' => HWE_ACCESS_META, 'compare' => 'NOT EXISTS' );
	$args['meta_query'] = $meta_query; // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query
	// Lo heredado de una categoría y las variaciones no llevan esas metas: por ids.
	$hidden = hwe_access_publicly_hidden_ids();
	if ( empty( $hidden ) ) {
		return $args;
	}
	if ( ! empty( $args['post__in'] ) && is_array( $args['post__in'] ) ) {
		$left             = array_values( array_diff( array_map( 'intval', $args['post__in'] ), $hidden ) );
		$args['post__in'] = empty( $left ) ? array( 0 ) : $left;
	}
	foreach ( array( 'post__not_in', 'post_parent__not_in' ) as $key ) {
		$current      = isset( $args[ $key ] ) && is_array( $args[ $key ] ) ? array_map( 'intval', $args[ $key ] ) : array();
		$args[ $key ] = array_values( array_unique( array_merge( $current, $hidden ) ) );
	}
	return $args;
}

/** IndexNow: lo que exige acceso no se anuncia. */
function hwe_access_announceable( $announce, $product_id = 0 ) {
	return '' !== hwe_access_product_requirement( (int) $product_id ) ? false : $announce;
}

if ( function_exists( 'add_action' ) ) {
	add_action( 'pre_get_posts', 'hwe_access_filter_posts', 25, 1 );
	add_action( 'pre_get_posts', 'hwe_access_filter_attachments', 25, 1 );
	add_action( 'pre_get_comments', 'hwe_access_filter_comment_query', 25, 1 );
	add_filter( 'comments_clauses', 'hwe_access_comment_clauses', 25, 2 );
	add_action( 'pre_get_terms', 'hwe_access_filter_terms', 25, 1 );
	add_filter( 'rest_pre_dispatch', 'hwe_access_guard', 16, 3 );
	add_filter( 'graphql_data_is_private', 'hwe_access_graphql_private', 25, 3 );
	add_action( 'woocommerce_store_api_validate_add_to_cart', 'hwe_access_validate_add_to_cart', 6, 1 );
	add_action( 'woocommerce_cart_loaded_from_session', 'hwe_access_clean_cart', 20, 1 );
	add_filter( 'rest_request_after_callbacks', 'hwe_access_filter_collections', 30, 3 );
	add_filter( 'oembed_request_post_id', 'hwe_access_oembed_post_id', 20, 1 );
	add_filter( 'hwe_memberships_product_visible', 'hwe_access_memberships_visible', 10, 3 );
	add_filter( 'woocommerce_product_feed_args', 'hwe_access_feed_args', 20, 1 );
	add_filter( 'hwe_product_announceable', 'hwe_access_announceable', 11, 2 );
	add_action( 'added_post_meta', 'hwe_access_mark_in_use', 10, 4 );
	add_action( 'updated_post_meta', 'hwe_access_mark_in_use', 10, 4 );
	add_action( 'added_term_meta', 'hwe_access_mark_in_use', 10, 4 );
	add_action( 'updated_term_meta', 'hwe_access_mark_in_use', 10, 4 );
}

/** Marca el acceso en uso al guardar un requisito en un producto o una categoría. */
function hwe_access_mark_in_use( $meta_id, $object_id, $meta_key, $meta_value ): void {
	if ( HWE_ACCESS_META === $meta_key && '' !== hwe_access_meta_requirement( (string) $meta_value ) ) {
		update_option( HWE_ACCESS_IN_USE_OPTION, 1, true );
	}
}
