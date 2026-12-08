<?php
/**
 * Plugin Name: HWE — Datos de compra por ámbito (tiendas por host)
 * Description: Separa por tienda los pedidos, el carrito persistente y la dirección de la
 *              cuenta cuando el BFF lo pide (`X-HWE-Scope`, `X-HWE-Scope-Isolation`). Sin
 *              esas cabeceras (sin tiendas por host), nada cambia.
 * Author:      Sergio Jauregui
 * Version:     1.0.0
 *
 * QUÉ HACE
 * --------
 * - Marca el pedido con su ámbito al crearlo por la Store API (`_hwe_scope`). Un pedido sin
 *   marca es del ámbito principal (compatibilidad con todo lo anterior).
 * - Con AISLAMIENTO (`X-HWE-Scope-Isolation: 1`, que el BFF manda solo en las rutas de un
 *   cliente y solo con tiendas por host), `wc/v3/orders` lista solo los pedidos del ámbito de
 *   la petición, y un pedido de otro ámbito responde 404 (como uno ajeno). Sin aislamiento
 *   (webhooks de pago, integraciones, el panel), se ve todo como siempre.
 * - En una petición de TIENDA (ámbito distinto del principal):
 *     · el carrito persistente de WooCommerce (meta del usuario, uno por sitio) no se lee ni
 *       se escribe: el carrito de la tienda vive en su propia sesión;
 *     · la Store API no copia la dirección del pedido ni la del carrito en la cuenta: la
 *       guarda como dirección de ese ámbito (`_hwe_scope_addresses`);
 *     · `wc/v3/customers/<id>` devuelve y guarda la dirección del ámbito, no la de la cuenta.
 *
 * Todo depende de `hwe_request_scope()` / `hwe_scope_isolated()` (`hwe-scope.php`), que solo
 * creen al BFF con el secreto interno.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/hwe-scope.php';

/** Meta del pedido con su ámbito (protegida: no sale ni entra por la REST). */
const HWE_SCOPE_ORDER_META = '_hwe_scope';

/** Meta del usuario con sus direcciones por ámbito: `[ámbito => ['billing' => …, 'shipping' => …]]`. */
const HWE_SCOPE_ADDRESSES_META = '_hwe_scope_addresses';

/** Ámbito con el que se marcó un pedido ('' = principal). */
function hwe_scope_of_order( $order ): string {
	if ( ! is_object( $order ) || ! method_exists( $order, 'get_meta' ) ) {
		return '';
	}
	$scope = (string) $order->get_meta( HWE_SCOPE_ORDER_META, true );
	return hwe_scope_is_valid_id( $scope ) ? $scope : '';
}

/** Marca el pedido con el ámbito de la petición al crearlo por la Store API. */
function hwe_scope_stamp_order( $order ): void {
	$scope = hwe_request_scope();
	if ( '' === $scope || ! is_object( $order ) || ! method_exists( $order, 'update_meta_data' ) ) {
		return;
	}
	$order->update_meta_data( HWE_SCOPE_ORDER_META, $scope );
}

/**
 * Filtra la colección `wc/v3/orders` por el ámbito de la petición (solo con aislamiento).
 *
 * @param array<string,mixed> $args
 * @return array<string,mixed>
 */
function hwe_scope_orders_query( $args ) {
	if ( ! is_array( $args ) || ! hwe_scope_isolated() ) {
		return $args;
	}
	$scope  = hwe_request_scope();
	$clause = '' === $scope
		? array( 'key' => HWE_SCOPE_ORDER_META, 'compare' => 'NOT EXISTS' )
		: array( 'key' => HWE_SCOPE_ORDER_META, 'value' => $scope, 'compare' => '=' );

	$meta_query = isset( $args['meta_query'] ) && is_array( $args['meta_query'] ) ? $args['meta_query'] : array();
	$meta_query[] = $clause;
	$args['meta_query'] = $meta_query; // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query
	return $args;
}

/**
 * Un pedido de otro ámbito responde 404 en `wc/v3/orders/<id>` (y sus subrutas) con
 * aislamiento, igual que un pedido que no existe.
 *
 * @param mixed $result
 * @param mixed $server
 * @param mixed $request
 * @return mixed
 */
function hwe_scope_guard_single_order( $result, $server = null, $request = null ) {
	if ( null !== $result || ! is_object( $request ) || ! method_exists( $request, 'get_route' ) ) {
		return $result;
	}
	if ( ! preg_match( '#^/wc/v3/orders/(\d+)(/|$)#', (string) $request->get_route(), $m ) ) {
		return $result;
	}
	if ( ! hwe_scope_isolated() || ! function_exists( 'wc_get_order' ) ) {
		return $result;
	}
	$order = wc_get_order( (int) $m[1] );
	if ( ! $order ) {
		return $result;
	}
	if ( hwe_scope_of_order( $order ) !== hwe_request_scope() ) {
		return new WP_Error( 'woocommerce_rest_shop_order_invalid_id', 'ID no válido.', array( 'status' => 404 ) );
	}
	return $result;
}

/** En una tienda, el carrito persistente del usuario (uno por sitio) no se usa. */
function hwe_scope_persistent_cart( $enabled ) {
	return '' === hwe_request_scope() ? $enabled : false;
}

/** Claves de dirección de la cuenta que la Store API no debe tocar en una tienda. */
function hwe_scope_is_address_meta( string $key ): bool {
	return 1 === preg_match( '/^(billing|shipping)_/', $key );
}

/** ¿Es esta una petición de la Store API de una tienda? */
function hwe_scope_store_api_request(): bool {
	if ( '' === hwe_request_scope() ) {
		return false;
	}
	$uri = isset( $_SERVER['REQUEST_URI'] ) ? (string) wp_unslash( $_SERVER['REQUEST_URI'] ) : '';
	return false !== strpos( $uri, '/wc/store/' ) || false !== strpos( $uri, 'rest_route=/wc/store/' );
}

/**
 * En la Store API de una tienda, no se escribe la dirección de la cuenta (`billing_*`,
 * `shipping_*`): el pedido la conserva y la dirección del ámbito se guarda aparte.
 *
 * @param mixed $check
 * @param mixed $object_id
 * @param mixed $meta_key
 * @return mixed
 */
function hwe_scope_block_account_address( $check, $object_id = 0, $meta_key = '' ) {
	if ( null !== $check || ! is_string( $meta_key ) || ! hwe_scope_is_address_meta( $meta_key ) ) {
		return $check;
	}
	return hwe_scope_store_api_request() ? true : $check;
}

/** Direcciones guardadas por ámbito de un usuario. */
function hwe_scope_addresses( int $user_id ): array {
	$all = get_user_meta( $user_id, HWE_SCOPE_ADDRESSES_META, true );
	return is_array( $all ) ? $all : array();
}

/** Guarda la dirección del ámbito actual del usuario. */
function hwe_scope_save_address( int $user_id, string $scope, array $billing, array $shipping ): void {
	if ( $user_id <= 0 || '' === $scope ) {
		return;
	}
	$all           = hwe_scope_addresses( $user_id );
	$all[ $scope ] = array(
		'billing'  => array_map( 'strval', $billing ),
		'shipping' => array_map( 'strval', $shipping ),
	);
	update_user_meta( $user_id, HWE_SCOPE_ADDRESSES_META, $all );
}

/** Tras pagar en una tienda, su dirección queda como la del ámbito (no la de la cuenta). */
function hwe_scope_remember_order_address( $order ): void {
	$scope = hwe_scope_of_order( $order );
	if ( '' === $scope || ! is_object( $order ) || ! method_exists( $order, 'get_customer_id' ) ) {
		return;
	}
	$user_id = (int) $order->get_customer_id();
	if ( $user_id <= 0 ) {
		return;
	}
	hwe_scope_save_address(
		$user_id,
		$scope,
		(array) $order->get_address( 'billing' ),
		(array) $order->get_address( 'shipping' )
	);
}

/**
 * `wc/v3/customers/<id>` en una tienda: devuelve la dirección del ámbito (vacía si aún no
 * tiene), nunca la de la cuenta.
 *
 * @param mixed $response
 * @param mixed $customer
 * @param mixed $request
 * @return mixed
 */
function hwe_scope_customer_response( $response, $customer = null, $request = null ) {
	$scope = hwe_request_scope();
	if ( '' === $scope || ! is_object( $response ) || ! method_exists( $response, 'get_data' ) ) {
		return $response;
	}
	$data    = $response->get_data();
	$user_id = isset( $data['id'] ) ? (int) $data['id'] : 0;
	$saved   = hwe_scope_addresses( $user_id )[ $scope ] ?? array();
	foreach ( array( 'billing', 'shipping' ) as $type ) {
		if ( isset( $data[ $type ] ) && is_array( $data[ $type ] ) ) {
			$own           = isset( $saved[ $type ] ) && is_array( $saved[ $type ] ) ? $saved[ $type ] : array();
			$data[ $type ] = array_map(
				static fn ( $key ) => (string) ( $own[ $key ] ?? '' ),
				array_combine( array_keys( $data[ $type ] ), array_keys( $data[ $type ] ) )
			);
		}
	}
	$response->set_data( $data );
	return $response;
}

/**
 * `PUT|POST wc/v3/customers/<id>` en una tienda: la dirección va al ámbito, no a la cuenta.
 *
 * @param mixed $result
 * @param mixed $server
 * @param mixed $request
 * @return mixed
 */
function hwe_scope_customer_update( $result, $server = null, $request = null ) {
	if ( null !== $result || ! is_object( $request ) || ! method_exists( $request, 'get_route' ) ) {
		return $result;
	}
	if ( ! in_array( $request->get_method(), array( 'PUT', 'PATCH', 'POST' ), true ) ) {
		return $result;
	}
	if ( ! preg_match( '#^/wc/v3/customers/(\d+)$#', (string) $request->get_route(), $m ) ) {
		return $result;
	}
	$scope = hwe_request_scope();
	if ( '' === $scope ) {
		return $result;
	}
	$billing  = $request->get_param( 'billing' );
	$shipping = $request->get_param( 'shipping' );
	if ( ! is_array( $billing ) && ! is_array( $shipping ) ) {
		return $result;
	}
	$user_id = (int) $m[1];
	$saved   = hwe_scope_addresses( $user_id )[ $scope ] ?? array();
	hwe_scope_save_address(
		$user_id,
		$scope,
		is_array( $billing ) ? $billing : (array) ( $saved['billing'] ?? array() ),
		is_array( $shipping ) ? $shipping : (array) ( $saved['shipping'] ?? array() )
	);
	$request->offsetUnset( 'billing' );
	$request->offsetUnset( 'shipping' );
	return $result;
}

if ( function_exists( 'add_action' ) ) {
	add_action( 'woocommerce_store_api_checkout_update_order_meta', 'hwe_scope_stamp_order', 5, 1 );
	add_action( 'woocommerce_store_api_checkout_order_processed', 'hwe_scope_remember_order_address', 20, 1 );
	add_filter( 'woocommerce_rest_orders_prepare_object_query', 'hwe_scope_orders_query', 20, 1 );
	add_filter( 'rest_pre_dispatch', 'hwe_scope_guard_single_order', 20, 3 );
	add_filter( 'rest_pre_dispatch', 'hwe_scope_customer_update', 20, 3 );
	add_filter( 'woocommerce_rest_prepare_customer', 'hwe_scope_customer_response', 20, 3 );
	add_filter( 'woocommerce_persistent_cart_enabled', 'hwe_scope_persistent_cart', 20, 1 );
	add_filter( 'update_user_metadata', 'hwe_scope_block_account_address', 20, 3 );
	add_filter( 'add_user_metadata', 'hwe_scope_block_account_address', 20, 3 );
}

/**
 * Añade `hwe_scope` (el ámbito del pedido, o '' para el principal) a la respuesta REST del
 * pedido y, con ella, a la carga de sus webhooks: el BFF decide con él si mide la compra y
 * si avisa fuera. Es de solo lectura (no está en el esquema de escritura).
 *
 * @param mixed $response
 * @param mixed $order
 * @return mixed
 */
function hwe_scope_order_response( $response, $order = null ) {
	if ( ! is_object( $response ) || ! method_exists( $response, 'get_data' ) ) {
		return $response;
	}
	$data              = $response->get_data();
	$data['hwe_scope'] = hwe_scope_of_order( $order );
	$response->set_data( $data );
	return $response;
}

if ( function_exists( 'add_filter' ) ) {
	add_filter( 'woocommerce_rest_prepare_shop_order_object', 'hwe_scope_order_response', 20, 2 );
}
