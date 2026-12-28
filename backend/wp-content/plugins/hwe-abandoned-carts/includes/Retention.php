<?php
/**
 * Purga diaria, por lotes, de los carritos más antiguos que los meses del Control Center.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Retention {

	public const HOOK = 'hwe_abandoned_carts_purge';

	public const BATCH = 500;

	/** Lotes por ejecución; lo que quede lo retoma la pasada siguiente. */
	public const MAX_BATCHES = 200;

	public static function register(): void {
		add_action( 'init', array( self::class, 'schedule' ) );
		add_action( self::HOOK, array( self::class, 'purge' ) );
	}

	public static function schedule(): void {
		if ( ! wp_next_scheduled( self::HOOK ) ) {
			wp_schedule_event( time() + HOUR_IN_SECONDS, 'daily', self::HOOK );
		}
	}

	public static function unschedule(): void {
		wp_clear_scheduled_hook( self::HOOK );
	}

	public static function purge(): void {
		$months = HWE_Abandoned_Carts_Settings::retentionMonths();
		if ( 0 === $months ) {
			return;
		}
		HWE_Abandoned_Carts_Guard::run(
			'purga',
			static function () use ( $months ): void {
				$before = (int) strtotime( "-{$months} months", time() );
				for ( $i = 0; $i < self::MAX_BATCHES; $i++ ) {
					if ( HWE_Abandoned_Carts_Store::purgeBatch( $before, self::BATCH ) < self::BATCH ) {
						return;
					}
				}
			}
		);
	}
}
