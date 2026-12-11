<?php
/**
 * Plugin Name: HWE — Ámbito de la petición (tiendas por host)
 * Description: Lee el ámbito de tienda que el BFF manda en `X-HWE-Scope`, solo si la
 *              petición trae el secreto interno. Sin la cabecera (o sin el secreto) el
 *              ámbito es el principal: todo funciona como siempre.
 * Author:      Sergio Jauregui
 * Version:     1.0.0
 *
 * POR QUÉ
 * -------
 * El frontend puede servir varias tiendas, cada una en su host (`HWE_HOSTS`). El BFF
 * deriva el ámbito del `Host` y se lo dice a WordPress en `X-HWE-Scope`. Esa cabecera
 * solo vale con el secreto interno (`hwe_bff_only_has_valid_secret`): cualquiera
 * podría mandarla, y quien no es el BFF no puede elegir ámbito.
 *
 * `hwe_request_scope()` devuelve el id del ámbito o '' (principal). Lo consultan los
 * módulos que separan datos por tienda (pedidos, direcciones, acceso por concesión).
 * Un id con formato inválido se trata como '' y se registra.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/hwe-bff-secret.php';

/** Cabecera del ámbito, tal como la ve PHP en $_SERVER. */
const HWE_SCOPE_SERVER_KEY = 'HTTP_X_HWE_SCOPE';

/** Formato del id de ámbito (el mismo que valida el frontend en `lib/hosts/map.ts`). */
const HWE_SCOPE_ID_PATTERN = '/^[a-z][a-z0-9-]{0,39}$/';

/** ¿Es un id de ámbito con formato válido? */
function hwe_scope_is_valid_id( string $scope ): bool {
	return 1 === preg_match( HWE_SCOPE_ID_PATTERN, $scope );
}

/**
 * Ruta REST de una petición, normalizada. WordPress empareja las rutas sin distinguir mayúsculas
 * (`@^…$@i`), y `$` admite un salto de línea final: un guarda que compare la ruta tal cual se
 * salta con `/wp/v2/Product/1` o con `/hwe/v1/best-sellers%0A`.
 *
 * @param mixed $request
 */
function hwe_rest_route( $request ): string {
	// Y sin espacios ni saltos de línea en los extremos: `$` admite un salto final (`…%0A`).
	return is_object( $request ) && method_exists( $request, 'get_route' ) ? strtolower( trim( (string) $request->get_route() ) ) : '';
}

/**
 * Ámbito de la petición actual: el id de la tienda, o '' para el principal.
 *
 * El filtro `hwe_request_scope` permite fijarlo en contextos sin petición del BFF
 * (WP-CLI, tareas programadas que procesan un pedido de una tienda); recibe el valor
 * leído de la cabecera y solo acepta un id válido o ''.
 */
function hwe_request_scope(): string {
	$scope = '';
	if ( isset( $_SERVER[ HWE_SCOPE_SERVER_KEY ] ) ) {
		$raw = trim( (string) wp_unslash( $_SERVER[ HWE_SCOPE_SERVER_KEY ] ) );
		if ( '' !== $raw && hwe_bff_only_has_valid_secret() ) {
			if ( hwe_scope_is_valid_id( $raw ) ) {
				$scope = $raw;
			} else {
				hwe_bff_only_log_throttled( 'scope-invalid', 'X-HWE-Scope con formato inválido: se usa el ámbito principal.' );
			}
		}
	}

	if ( function_exists( 'apply_filters' ) ) {
		$filtered = apply_filters( 'hwe_request_scope', $scope );
		if ( is_string( $filtered ) && ( '' === $filtered || hwe_scope_is_valid_id( $filtered ) ) ) {
			$scope = $filtered;
		}
	}

	return $scope;
}

/** Cabecera de aislamiento, tal como la ve PHP en $_SERVER. */
const HWE_SCOPE_ISOLATION_SERVER_KEY = 'HTTP_X_HWE_SCOPE_ISOLATION';

/**
 * ¿Pide el BFF aislar los datos de compra por ámbito? (`X-HWE-Scope-Isolation: 1`, solo con
 * el secreto interno.) El BFF la manda en las rutas de un cliente cuando hay tiendas por
 * host; los webhooks de pago y las integraciones no la mandan y lo ven todo.
 */
function hwe_scope_isolated(): bool {
	if ( ! isset( $_SERVER[ HWE_SCOPE_ISOLATION_SERVER_KEY ] ) ) {
		return false;
	}
	$raw = trim( (string) wp_unslash( $_SERVER[ HWE_SCOPE_ISOLATION_SERVER_KEY ] ) );
	return '1' === $raw && hwe_bff_only_has_valid_secret();
}

/**
 * ¿Se puede anunciar el producto en el sitio principal (IndexNow)? Por defecto, sí. Un
 * módulo que separa productos por tienda o restringe su acceso devuelve `false` con el
 * filtro `hwe_product_announceable` (bool $announce, int $product_id): solo puede
 * QUITAR (un valor no booleano cuenta como `false`).
 */
function hwe_product_announceable( int $product_id ): bool {
	if ( $product_id <= 0 ) {
		return false;
	}
	if ( ! function_exists( 'apply_filters' ) ) {
		return true;
	}
	return true === apply_filters( 'hwe_product_announceable', true, $product_id );
}

/**
 * Marca `hwe_announce` en la carga de los webhooks de producto. El BFF solo anuncia en
 * IndexNow los productos con `hwe_announce: true` cuando hay tiendas por host; sin mapa
 * de hosts, el BFF ignora la marca.
 *
 * @param mixed $payload
 * @param mixed $resource
 * @param mixed $resource_id
 * @return mixed
 */
function hwe_scope_webhook_payload( $payload, $resource = '', $resource_id = 0 ) {
	if ( ! is_array( $payload ) || 'product' !== $resource ) {
		return $payload;
	}
	$payload['hwe_announce'] = hwe_product_announceable( (int) $resource_id );
	return $payload;
}

if ( function_exists( 'add_filter' ) ) {
	add_filter( 'woocommerce_webhook_payload', 'hwe_scope_webhook_payload', 20, 3 );
}
