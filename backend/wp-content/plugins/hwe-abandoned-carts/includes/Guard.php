<?php
/**
 * La red de seguridad del módulo: medir nunca puede romper el carrito ni el pago.
 *
 * Todo lo que se ejecuta dentro de una petición de compra pasa por `run()`: una excepción o un
 * error se anota en el log y la petición sigue. También se silencia la salida de errores de
 * `$wpdb`, que con `WP_DEBUG_DISPLAY` imprime HTML dentro de la respuesta JSON.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Guard {

	/**
	 * @template T
	 * @param string       $context Qué se estaba haciendo (va al log).
	 * @param callable():T $work
	 * @return T|null `null` si falló.
	 */
	public static function run( string $context, callable $work ): mixed {
		global $wpdb;
		$canSuppress = is_object( $wpdb ) && method_exists( $wpdb, 'suppress_errors' );
		$previous    = $canSuppress ? $wpdb->suppress_errors( true ) : false;
		try {
			return $work();
		} catch ( \Throwable $e ) {
			error_log( '[hwe] abandoned-carts: ' . $context . ': ' . $e->getMessage() );
			return null;
		} finally {
			if ( $canSuppress ) {
				$wpdb->suppress_errors( $previous );
			}
		}
	}
}
