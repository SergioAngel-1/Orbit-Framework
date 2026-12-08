<?php
/**
 * Privacidad del acceso por concesión: las solicitudes (tienda, estado, fecha de nacimiento si
 * se pidió, declaración, fechas y motivo) entran en la exportación y el borrado de datos de
 * WordPress. Finalidad: decidir el acceso a una tienda. Retención: mientras la concesión exista;
 * se borran con la cuenta o a petición. Nunca se guarda una copia de un documento.
 */

defined( 'ABSPATH' ) || exit;

/** Filas de un usuario (por correo). */
function hwe_access_rows_for_email( string $email ): array {
	$user = get_user_by( 'email', $email );
	if ( ! $user ) {
		return array( 0, array() );
	}
	hwe_access_install();
	global $wpdb;
	$table = hwe_access_table();
	$rows  = $wpdb->get_results( $wpdb->prepare( "SELECT * FROM {$table} WHERE user_id = %d", (int) $user->ID ), ARRAY_A ); // phpcs:ignore
	return array( (int) $user->ID, array_map( 'hwe_access_row', is_array( $rows ) ? $rows : array() ) );
}

function hwe_access_privacy_export( string $email, int $page = 1 ): array {
	list( , $rows ) = hwe_access_rows_for_email( $email );
	$items = array();
	foreach ( $rows as $row ) {
		$data = array(
			array( 'name' => 'Tienda', 'value' => $row['scope'] ),
			array( 'name' => 'Estado', 'value' => $row['status'] ),
			array( 'name' => 'Solicitada', 'value' => $row['created_at'] ),
			array( 'name' => 'Actualizada', 'value' => $row['updated_at'] ),
		);
		foreach ( $row['data'] as $key => $value ) {
			$data[] = array( 'name' => (string) $key, 'value' => (string) $value );
		}
		if ( '' !== $row['reason'] ) {
			$data[] = array( 'name' => 'Motivo', 'value' => $row['reason'] );
		}
		$items[] = array(
			'group_id'          => 'hwe-access',
			'group_label'       => 'Accesos a tiendas',
			'group_description' => 'Solicitudes de acceso a tiendas con registro aprobado. Finalidad: decidir el acceso.',
			'item_id'           => 'hwe-access-' . $row['id'],
			'data'              => $data,
		);
	}
	list( $user_id ) = hwe_access_rows_for_email( $email );
	if ( $user_id > 0 ) {
		foreach ( hwe_access_history( $user_id ) as $entry ) {
			$items[] = array(
				'group_id'    => 'hwe-access-history',
				'group_label' => 'Historial de accesos a tiendas',
				'item_id'     => 'hwe-access-log-' . (int) ( $entry['id'] ?? 0 ),
				'data'        => array(
					array( 'name' => 'Tienda', 'value' => (string) ( $entry['scope'] ?? '' ) ),
					array( 'name' => 'Estado', 'value' => (string) ( $entry['status'] ?? '' ) ),
					array( 'name' => 'Motivo', 'value' => (string) ( $entry['reason'] ?? '' ) ),
					array( 'name' => 'Fecha', 'value' => (string) ( $entry['created_at'] ?? '' ) ),
				),
			);
		}
	}
	return array( 'data' => $items, 'done' => true );
}

function hwe_access_privacy_erase( string $email, int $page = 1 ): array {
	list( $user_id, $rows ) = hwe_access_rows_for_email( $email );
	if ( $user_id > 0 && ! empty( $rows ) ) {
		global $wpdb;
		$wpdb->delete( hwe_access_table(), array( 'user_id' => $user_id ) );
		$wpdb->delete( hwe_access_log_table(), array( 'user_id' => $user_id ) );
		hwe_access_forget_cache();
	}
	return array( 'items_removed' => count( $rows ) > 0, 'items_retained' => false, 'messages' => array(), 'done' => true );
}

if ( function_exists( 'add_filter' ) ) {
	add_filter(
		'wp_privacy_personal_data_exporters',
		static function ( array $exporters ): array {
			$exporters['hwe-access'] = array( 'exporter_friendly_name' => 'Accesos a tiendas', 'callback' => 'hwe_access_privacy_export' );
			return $exporters;
		}
	);
	add_filter(
		'wp_privacy_personal_data_erasers',
		static function ( array $erasers ): array {
			$erasers['hwe-access'] = array( 'eraser_friendly_name' => 'Accesos a tiendas', 'callback' => 'hwe_access_privacy_erase' );
			return $erasers;
		}
	);
	// Al borrar el usuario, sus solicitudes también.
	add_action(
		'deleted_user',
		static function ( $user_id ): void {
			global $wpdb;
			if ( isset( $wpdb ) && method_exists( $wpdb, 'delete' ) ) {
				$wpdb->delete( hwe_access_table(), array( 'user_id' => (int) $user_id ) );
				$wpdb->delete( hwe_access_log_table(), array( 'user_id' => (int) $user_id ) );
			}
		}
	);
}
