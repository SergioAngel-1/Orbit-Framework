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

	/**
	 * Estados de «pedido hecho que se cobra a mano»: `on-hold` y los que añada la instancia con
	 * `hwe_abandoned_carts_awaiting_statuses` (con o sin el prefijo `wc-`). `on-hold` no se puede quitar.
	 *
	 * @return list<string>
	 */
	public static function awaitingStatuses(): array {
		$statuses = array( self::ON_HOLD );
		foreach ( (array) apply_filters( 'hwe_abandoned_carts_awaiting_statuses', $statuses ) as $status ) {
			$status = is_string( $status ) ? preg_replace( '/^wc-/', '', $status ) : '';
			// Va dentro del SQL de `sql()`: solo la forma de un estado de WordPress.
			if ( 1 === preg_match( '/^[a-z0-9_-]{1,32}$/D', $status ) ) {
				$statuses[] = $status;
			}
		}
		return array_values( array_unique( $statuses ) );
	}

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
		if ( in_array( $row['order_status'] ?? null, self::awaitingStatuses(), true ) ) {
			return self::AWAITING_PAYMENT;
		}
		$idle = $now - (int) strtotime( $row['last_activity_at'] . ' UTC' );
		return $idle >= $threshold ? self::ABANDONED : self::ACTIVE;
	}

	/** La misma regla como expresión de SQL sobre las columnas de `hwe_carts`, ya preparada. */
	public static function sql( int $now, int $threshold ): string {
		global $wpdb;
		$awaiting = implode( "','", self::awaitingStatuses() );
		return (string) $wpdb->prepare(
			"CASE WHEN excluded IS NOT NULL THEN 'excluded'"
			. " WHEN purchased_at IS NOT NULL AND max_gap >= %d THEN 'recovered'"
			. " WHEN purchased_at IS NOT NULL THEN 'purchased'"
			. " WHEN order_status IN ('{$awaiting}') THEN 'awaiting_payment'"
			. " WHEN last_activity_at <= %s THEN 'abandoned'"
			. " ELSE 'active' END",
			array( $threshold, gmdate( 'Y-m-d H:i:s', $now - $threshold ) )
		);
	}
}
