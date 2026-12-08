<?php
/**
 * Pantalla «Accesos» del panel (Usuarios → Accesos): solicitudes por tienda y estado, decisiones
 * (aprobar, rechazar o revocar; rechazar y revocar exigen motivo) y configuración de acceso por
 * tienda. Ver: `list_users`. Decidir y configurar: `edit_users`.
 */

defined( 'ABSPATH' ) || exit;

const HWE_ACCESS_ADMIN_SLUG = 'hwe-access';

function hwe_access_admin_menu(): void {
	add_users_page( 'Accesos', 'Accesos', 'list_users', HWE_ACCESS_ADMIN_SLUG, 'hwe_access_admin_render' );
}

/** Lista de concesiones filtrada (sin datos de la solicitud: los ve quien decide, en detalle). */
function hwe_access_admin_rows( string $scope, string $status ): array {
	hwe_access_install();
	global $wpdb;
	$table  = hwe_access_table();
	$where  = array( '1=1' );
	$params = array();
	if ( '' !== $scope ) {
		$where[]  = 'scope = %s';
		$params[] = $scope;
	}
	if ( in_array( $status, HWE_ACCESS_STATUSES, true ) ) {
		$where[]  = 'status = %s';
		$params[] = $status;
	}
	$sql = "SELECT * FROM {$table} WHERE " . implode( ' AND ', $where ) . ' ORDER BY updated_at DESC LIMIT 200';
	$rows = $params ? $wpdb->get_results( $wpdb->prepare( $sql, ...$params ), ARRAY_A ) : $wpdb->get_results( $sql, ARRAY_A ); // phpcs:ignore
	return array_map( 'hwe_access_row', is_array( $rows ) ? $rows : array() );
}

/**
 * Procesa una decisión o una configuración enviada desde la pantalla. Devuelve el aviso.
 *
 * @param array<string,mixed> $post
 */
function hwe_access_admin_handle( array $post ): string {
	if ( ! current_user_can( 'edit_users' ) ) {
		return 'No tienes permiso para decidir accesos.';
	}
	$action = (string) ( $post['hwe_access_action'] ?? '' );
	if ( 'decide' === $action ) {
		$result = hwe_access_decide(
			(int) ( $post['user_id'] ?? 0 ),
			(string) ( $post['scope'] ?? '' ),
			(string) ( $post['status'] ?? '' ),
			sanitize_textarea_field( (string) ( $post['reason'] ?? '' ) ),
			(int) get_current_user_id()
		);
		return $result['ok'] ? 'Decisión guardada.' : 'No se guardó: ' . $result['error'] . '.';
	}
	if ( 'config' === $action ) {
		$scope = sanitize_key( (string) ( $post['scope'] ?? '' ) );
		if ( ! hwe_scope_is_valid_id( $scope ) ) {
			return 'Identificador de tienda no válido.';
		}
		$requirement = (string) ( $post['requirement'] ?? '' );
		hwe_access_save_scope_config(
			$scope,
			in_array( $requirement, array( 'session', 'grant' ), true )
				? array(
					'requirement' => $requirement,
					'approval'    => 'auto' === ( $post['approval'] ?? '' ) ? 'auto' : 'manual',
					'fields'      => array_values( array_intersect( HWE_ACCESS_FIELDS, (array) ( $post['fields'] ?? array() ) ) ),
				)
				: null
		);
		return 'Configuración guardada.';
	}
	return '';
}

function hwe_access_admin_render(): void {
	$notice = '';
	if ( 'POST' === ( $_SERVER['REQUEST_METHOD'] ?? '' ) && check_admin_referer( 'hwe_access_admin' ) ) {
		$notice = hwe_access_admin_handle( wp_unslash( $_POST ) );
	}
	$scope  = isset( $_GET['scope'] ) ? sanitize_key( wp_unslash( $_GET['scope'] ) ) : '';
	$status = isset( $_GET['status'] ) ? sanitize_key( wp_unslash( $_GET['status'] ) ) : 'pending';
	$rows   = hwe_access_admin_rows( $scope, $status );

	echo '<div class="wrap"><h1>Accesos</h1>';
	if ( '' !== $notice ) {
		echo '<div class="notice notice-info"><p>' . esc_html( $notice ) . '</p></div>';
	}
	echo '<form method="get"><input type="hidden" name="page" value="' . esc_attr( HWE_ACCESS_ADMIN_SLUG ) . '">';
	echo '<label>Tienda <input name="scope" value="' . esc_attr( $scope ) . '"></label> ';
	echo '<label>Estado <select name="status">';
	foreach ( array_merge( array( '' ), HWE_ACCESS_STATUSES ) as $value ) {
		echo '<option value="' . esc_attr( $value ) . '"' . selected( $status, $value, false ) . '>' . esc_html( '' === $value ? 'Todos' : $value ) . '</option>';
	}
	echo '</select></label> <button class="button">Filtrar</button></form>';

	echo '<table class="widefat striped"><thead><tr><th>Usuario</th><th>Tienda</th><th>Estado</th><th>Datos</th><th>Actualizada</th><th>Decidir</th></tr></thead><tbody>';
	foreach ( $rows as $row ) {
		$user = get_userdata( $row['user_id'] );
		echo '<tr><td>' . esc_html( $user ? $user->user_email : '#' . $row['user_id'] ) . '</td>';
		echo '<td>' . esc_html( $row['scope'] ) . '</td><td>' . esc_html( $row['status'] ) . '</td>';
		echo '<td>' . esc_html( (string) wp_json_encode( $row['data'] ) ) . '</td><td>' . esc_html( $row['updated_at'] ) . '</td><td>';
		if ( current_user_can( 'edit_users' ) ) {
			echo '<form method="post">';
			wp_nonce_field( 'hwe_access_admin' );
			echo '<input type="hidden" name="hwe_access_action" value="decide"><input type="hidden" name="user_id" value="' . esc_attr( (string) $row['user_id'] ) . '"><input type="hidden" name="scope" value="' . esc_attr( $row['scope'] ) . '">';
			echo '<select name="status"><option value="approved">Aprobar</option><option value="rejected">Rechazar</option><option value="revoked">Revocar</option></select> ';
			echo '<input name="reason" placeholder="Motivo (obligatorio al rechazar o revocar)"> <button class="button">Guardar</button></form>';
		}
		echo '</td></tr>';
	}
	echo '</tbody></table>';

	if ( current_user_can( 'edit_users' ) ) {
		echo '<h2>Acceso por tienda</h2><form method="post">';
		wp_nonce_field( 'hwe_access_admin' );
		echo '<input type="hidden" name="hwe_access_action" value="config">';
		echo '<p><label>Tienda (ámbito) <input name="scope" required pattern="[a-z][a-z0-9-]{0,39}"></label></p>';
		echo '<p><label>Requisito <select name="requirement"><option value="">Ninguno</option><option value="session">Sesión iniciada</option><option value="grant">Sesión y concesión aprobada</option></select></label></p>';
		echo '<p><label>Aprobación <select name="approval"><option value="manual">Manual</option><option value="auto">Automática</option></select></label></p>';
		echo '<p>Datos de la solicitud: <label><input type="checkbox" name="fields[]" value="birthdate"> fecha de nacimiento (≥ 18)</label> <label><input type="checkbox" name="fields[]" value="declaration"> declaración</label></p>';
		echo '<p><button class="button button-primary">Guardar</button></p></form>';
	}
	echo '</div>';
}

if ( function_exists( 'add_action' ) ) {
	add_action( 'admin_menu', 'hwe_access_admin_menu' );
	add_action( 'admin_init', 'hwe_access_install' );
}
