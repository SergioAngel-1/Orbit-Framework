<?php
/**
 * El resultado de un intento de compra: la única definición de «abandonado».
 *
 * Función pura (fila, ahora, umbral): se calcula al leer, así que cambiar el umbral recalcula
 * también el pasado. Quien agregue en SQL debe dar lo mismo que esta función, fila a fila.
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
}
