<?php
/**
 * Lo que WordPress no puede ver y aporta el BFF en cabeceras de la Store API.
 *
 *  · `X-HWE-Cart-Device`: `mobile` | `desktop`.
 *  · `X-HWE-Cart-Source`: `tipo;fuente;medio;campaña`, cada parte con `encodeURIComponent`.
 *  · `X-HWE-Cart-Event`: `checkout` | `discarded`, en un `GET /cart` propio.
 *  · `X-HWE-Cart-Measured`: `1` en una tienda por host que puede medir (WordPress no conoce el
 *    mapa de hosts). Sin ella, esa tienda no se registra: medir de más no tiene arreglo.
 *
 * Lo inválido se ignora: nunca se recorta ni se corrige.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Signals {

	public const EVENT_CHECKOUT  = 'checkout';
	public const EVENT_DISCARDED = 'discarded';

	private const DEVICES     = array( 'mobile', 'desktop' );
	private const EVENTS      = array( self::EVENT_CHECKOUT, self::EVENT_DISCARDED );
	private const MAX_LENGTH  = 100;
	private const SOURCE_KEYS = array( 'source_type', 'source', 'medium', 'campaign' );

	public static function device( \WP_REST_Request $request ): ?string {
		return self::oneOf( $request->get_header( 'x_hwe_cart_device' ), self::DEVICES );
	}

	public static function event( \WP_REST_Request $request ): ?string {
		return self::oneOf( $request->get_header( 'x_hwe_cart_event' ), self::EVENTS );
	}

	/** ¿Se puede registrar esta petición? La tienda principal, siempre. */
	public static function measured( \WP_REST_Request $request, string $scope ): bool {
		return '' === $scope || '1' === $request->get_header( 'x_hwe_cart_measured' );
	}

	/**
	 * Origen por columnas; una parte vacía o inválida queda en `null`.
	 *
	 * @return array{source_type:?string,source:?string,medium:?string,campaign:?string}|null
	 *         `null` sin cabecera, sin sus cuatro partes o sin ninguna válida.
	 */
	public static function source( \WP_REST_Request $request ): ?array {
		$parts = explode( ';', (string) $request->get_header( 'x_hwe_cart_source' ) );
		if ( count( $parts ) !== count( self::SOURCE_KEYS ) ) {
			return null;
		}
		$source = array_combine( self::SOURCE_KEYS, array_map( array( self::class, 'part' ), $parts ) );
		return array_filter( $source, 'is_string' ) ? $source : null;
	}

	private static function part( string $raw ): ?string {
		$value = trim( rawurldecode( $raw ) );
		// `/u` hace fallar también el UTF-8 inválido. Una «@» delata un correo metido en un
		// parámetro de campaña: este registro no guarda correos.
		if ( 1 !== preg_match( '/^[^\p{C}@]{1,' . self::MAX_LENGTH . '}$/u', $value ) ) {
			return null;
		}
		return $value;
	}

	/** @param list<string> $allowed */
	private static function oneOf( mixed $value, array $allowed ): ?string {
		return is_string( $value ) && in_array( $value, $allowed, true ) ? $value : null;
	}
}
