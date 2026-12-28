<?php
/**
 * Ajustes del módulo `abandoned-carts`: el grupo reservado `abandoned_carts` del Control Center
 * (el núcleo lo declara vacío) y su lectura saneada. Ninguno es público: el frontend no los usa.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Settings {

	/** Clave raíz del grupo en `hwe_config`. */
	public const GROUP = 'abandoned_carts';

	public const DEFAULT_THRESHOLD_HOURS  = 24;
	public const MIN_THRESHOLD_HOURS      = 1;
	public const MAX_THRESHOLD_HOURS      = 168;
	public const DEFAULT_RETENTION_MONTHS = 24;
	public const MAX_RETENTION_MONTHS     = 120;

	public static function register(): void {
		add_filter( 'hwe_control_center_schema', array( self::class, 'schema' ) );
	}

	/**
	 * Puebla el grupo raíz reservado.
	 *
	 * @param mixed $schema
	 * @return mixed
	 */
	public static function schema( $schema ) {
		if ( ! is_array( $schema ) || ! is_array( $schema[ self::GROUP ]['children'] ?? null ) ) {
			return $schema;
		}

		$schema[ self::GROUP ]['children'] += array(
			'threshold_hours'  => array(
				'type'        => 'number',
				'label'       => 'Horas sin actividad para darlo por abandonado',
				'default'     => (string) self::DEFAULT_THRESHOLD_HOURS,
				'min'         => self::MIN_THRESHOLD_HOURS,
				'max'         => self::MAX_THRESHOLD_HOURS,
				'public'      => false,
				'description' => 'Un carrito sin compra y sin movimiento durante estas horas cuenta como abandonado. Cambiarlo recalcula también los periodos pasados.',
			),
			'retention_months' => array(
				'type'        => 'number',
				'label'       => 'Meses que se conserva el registro',
				'default'     => (string) self::DEFAULT_RETENTION_MONTHS,
				'min'         => 0,
				'max'         => self::MAX_RETENTION_MONTHS,
				'public'      => false,
				'description' => 'Los carritos más antiguos se borran cada día. 0 = conservar siempre.',
			),
		);

		return $schema;
	}

	/** Umbral de abandono, en horas (1–168). */
	public static function thresholdHours(): int {
		$hours = self::readInt( 'threshold_hours', self::DEFAULT_THRESHOLD_HOURS );
		return min( self::MAX_THRESHOLD_HOURS, max( self::MIN_THRESHOLD_HOURS, $hours ) );
	}

	/** Umbral de abandono, en segundos: el que recibe `Outcome::of()`. */
	public static function thresholdSeconds(): int {
		return self::thresholdHours() * HOUR_IN_SECONDS;
	}

	/** Meses de conservación; 0 = no borrar nunca. */
	public static function retentionMonths(): int {
		$months = self::readInt( 'retention_months', self::DEFAULT_RETENTION_MONTHS );
		// Un negativo solo puede venir de una escritura a mano: no debe significar «no borrar nunca»
		// ni «borrarlo todo».
		return $months < 0 ? self::DEFAULT_RETENTION_MONTHS : min( self::MAX_RETENTION_MONTHS, $months );
	}

	private static function readInt( string $key, int $default ): int {
		if ( ! class_exists( 'HWE\\ControlCenter\\Storage' ) ) {
			return $default;
		}
		try {
			$value = \HWE\ControlCenter\Storage::get( array( self::GROUP, $key ), $default );
		} catch ( \Throwable $e ) {
			error_log( '[hwe] abandoned-carts: no se pudo leer la configuración: ' . $e->getMessage() );
			return $default;
		}
		return is_numeric( $value ) ? (int) $value : $default;
	}
}
