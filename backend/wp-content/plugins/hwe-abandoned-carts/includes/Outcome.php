<?php
/**
 * El resultado de un intento de compra: la única definición de «abandonado».
 *
 * Se calcula al leer (fila, ahora, umbral), así que cambiar el umbral recalcula también el pasado.
 * `of()` la aplica a una fila y `sql()` la expresa para agregar en la base de datos: van juntas
 * porque son la misma regla, y un test pasa las mismas filas por las dos.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Outcome {

	public const EXCLUDED         = 'excluded';
	public const RECOVERED        = 'recovered';
	public const PURCHASED        = 'purchased';
	public const AWAITING_PAYMENT = 'awaiting_payment';
	public const ABANDONED        = 'abandoned';
	public const ACTIVE           = 'active';

	/** Estado de WooCommerce de un pedido hecho que se cobra a mano. */
	public const ON_HOLD = 'on-hold';

	/** Resultados que entran en la tasa: abandonados / (abandonados + comprados + recuperados). */
	public const RATED = array( self::ABANDONED, self::PURCHASED, self::RECOVERED );

	/**
	 * Primera condición que se cumpla.
	 *
	 * @param array<string,mixed> $row       Fila de `hwe_carts`.
	 * @param int                 $now       Timestamp UTC.
	 * @param int                 $threshold Umbral de abandono, en segundos.
	 */
	public static function of( array $row, int $now, int $threshold ): string {
		if ( ! empty( $row['excluded'] ) ) {
			return self::EXCLUDED;
		}
		if ( ! empty( $row['purchased_at'] ) ) {
			return (int) ( $row['max_gap'] ?? 0 ) >= $threshold ? self::RECOVERED : self::PURCHASED;
		}
		if ( self::ON_HOLD === ( $row['order_status'] ?? null ) ) {
			return self::AWAITING_PAYMENT;
		}
		$idle = $now - (int) strtotime( $row['last_activity_at'] . ' UTC' );
		return $idle >= $threshold ? self::ABANDONED : self::ACTIVE;
	}

	/** La misma regla como expresión de SQL sobre las columnas de `hwe_carts`, ya preparada. */
	public static function sql( int $now, int $threshold ): string {
		global $wpdb;
		return (string) $wpdb->prepare(
			"CASE WHEN excluded IS NOT NULL THEN 'excluded'"
			. " WHEN purchased_at IS NOT NULL AND max_gap >= %d THEN 'recovered'"
			. " WHEN purchased_at IS NOT NULL THEN 'purchased'"
			. " WHEN order_status = 'on-hold' THEN 'awaiting_payment'"
			. " WHEN last_activity_at <= %s THEN 'abandoned'"
			. " ELSE 'active' END",
			array( $threshold, gmdate( 'Y-m-d H:i:s', $now - $threshold ) )
		);
	}
}
