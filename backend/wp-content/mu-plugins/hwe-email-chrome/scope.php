<?php
/**
 * Ámbito del correo (tiendas por host).
 *
 * Un correo de un pedido de una tienda sale con la base de enlaces, la marca y el remitente
 * de esa tienda. El núcleo no sabe cuáles son: los da la instancia con estos filtros, que
 * solo se aplican cuando el ámbito NO es el principal (sin tiendas, nada cambia):
 *
 *   hwe_email_frontend_base  (string $base, string $scope): string  origen del frontend
 *   hwe_email_brand_name     (string $name, string $scope): string
 *   hwe_email_logo_url       (string $url,  string $scope): string
 *   hwe_email_color          (string $hex,  string $scope, string $name): string
 *   hwe_email_from_address   (string $from, string $scope): string
 *   hwe_email_from_name      (string $name, string $scope): string
 *
 * El ámbito sale del pedido del correo (`_hwe_scope`, `hwe-scope-data.php`) o, si el correo
 * no es de un pedido (alta de cuenta, reseteo), del ámbito de la petición del BFF.
 */

defined( 'ABSPATH' ) || exit;

/** Pila de ámbitos fijados mientras se renderiza un correo. */
$GLOBALS['hwe_email_scope_stack'] = $GLOBALS['hwe_email_scope_stack'] ?? array();

/** Ámbito del correo en curso ('' = principal). */
function hwe_email_scope(): string {
	$stack = $GLOBALS['hwe_email_scope_stack'] ?? array();
	if ( ! empty( $stack ) ) {
		return (string) end( $stack );
	}
	return function_exists( 'hwe_request_scope' ) ? hwe_request_scope() : '';
}

/** Ámbito de un objeto de correo de WooCommerce (el de su pedido, si lo tiene). */
function hwe_email_scope_of( $email ): string {
	$object = is_object( $email ) && isset( $email->object ) ? $email->object : null;
	if ( null !== $object && function_exists( 'hwe_scope_of_order' ) && is_object( $object ) && method_exists( $object, 'get_meta' ) ) {
		return hwe_scope_of_order( $object );
	}
	return hwe_email_scope();
}

/**
 * Ejecuta `$render` con `$scope` como ámbito del correo.
 *
 * @template T
 * @param callable():T $render
 * @return T
 */
function hwe_email_with_scope( string $scope, callable $render ) {
	$GLOBALS['hwe_email_scope_stack'][] = $scope;
	try {
		return $render();
	} finally {
		array_pop( $GLOBALS['hwe_email_scope_stack'] );
	}
}

/**
 * Aplica un filtro de ámbito: solo con un ámbito de tienda y solo si devuelve una cadena no
 * vacía; si no, el valor de siempre.
 *
 * @param mixed ...$extra
 */
function hwe_email_scoped_value( string $filter, string $value, string $scope, ...$extra ): string {
	if ( '' === $scope || ! function_exists( 'apply_filters' ) ) {
		return $value;
	}
	$filtered = apply_filters( $filter, $value, $scope, ...$extra );
	return is_string( $filtered ) && '' !== trim( $filtered ) ? $filtered : $value;
}
