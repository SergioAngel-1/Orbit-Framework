<?php
/**
 * Configuración de acceso por tienda y servicio de concesiones (`hwe-access.php`).
 */

defined( 'ABSPATH' ) || exit;

/** Opción con la configuración de acceso por ámbito. */
const HWE_ACCESS_SCOPES_OPTION = 'hwe_access_scopes';

/** Opción que dice si hay algún requisito de acceso (si no, nada que filtrar). */
const HWE_ACCESS_IN_USE_OPTION = 'hwe_access_in_use';

/** Meta del requisito en un producto o una categoría (`session` | `grant`). */
const HWE_ACCESS_META = '_hwe_access';

/** Versión del esquema de la tabla de concesiones. */
const HWE_ACCESS_DB_VERSION = '2';

/** Estados de una concesión. */
const HWE_ACCESS_STATUSES = array( 'pending', 'approved', 'rejected', 'revoked' );

/** Campos de solicitud que un ámbito puede pedir. */
const HWE_ACCESS_FIELDS = array( 'birthdate', 'declaration' );

/** Nombre de la tabla de concesiones. */
function hwe_access_table(): string {
	global $wpdb;
	return $wpdb->prefix . 'hwe_access_grants';
}

/** Nombre de la tabla del historial de solicitudes y decisiones. */
function hwe_access_log_table(): string {
	global $wpdb;
	return $wpdb->prefix . 'hwe_access_grant_log';
}

/** Crea o actualiza la tabla (idempotente; se llama en `admin_init` y antes de escribir). */
function hwe_access_install(): void {
	if ( HWE_ACCESS_DB_VERSION === (string) get_option( 'hwe_access_db_version', '' ) ) {
		return;
	}
	global $wpdb;
	$table   = hwe_access_table();
	$charset = $wpdb->get_charset_collate();
	require_once ABSPATH . 'wp-admin/includes/upgrade.php';
	dbDelta(
		"CREATE TABLE {$table} (
			id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
			user_id bigint(20) unsigned NOT NULL,
			scope varchar(40) NOT NULL DEFAULT '',
			status varchar(20) NOT NULL DEFAULT 'pending',
			data longtext NULL,
			reason text NULL,
			decided_by bigint(20) unsigned NULL,
			created_at datetime NOT NULL,
			updated_at datetime NOT NULL,
			PRIMARY KEY  (id),
			UNIQUE KEY user_scope (user_id, scope),
			KEY scope_status (scope, status)
		) {$charset};"
	);
	$log = hwe_access_log_table();
	dbDelta(
		"CREATE TABLE {$log} (
			id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
			user_id bigint(20) unsigned NOT NULL,
			scope varchar(40) NOT NULL DEFAULT '',
			status varchar(20) NOT NULL,
			reason text NULL,
			decided_by bigint(20) unsigned NOT NULL DEFAULT 0,
			created_at datetime NOT NULL,
			PRIMARY KEY  (id),
			KEY user_scope (user_id, scope)
		) {$charset};"
	);
	update_option( 'hwe_access_db_version', HWE_ACCESS_DB_VERSION, true );
}

/**
 * Configuración de acceso de un ámbito ('' = principal), normalizada, o `null` si no exige nada.
 *
 * @return array{requirement:string,approval:string,fields:list<string>}|null
 */
function hwe_access_scope_config( string $scope ): ?array {
	$all = get_option( HWE_ACCESS_SCOPES_OPTION, array() );
	$raw = is_array( $all ) && isset( $all[ $scope ] ) && is_array( $all[ $scope ] ) ? $all[ $scope ] : null;
	if ( null === $raw ) {
		return null;
	}
	$requirement = in_array( $raw['requirement'] ?? '', array( 'session', 'grant' ), true ) ? $raw['requirement'] : '';
	if ( '' === $requirement ) {
		return null;
	}
	return array(
		'requirement' => $requirement,
		'approval'    => 'auto' === ( $raw['approval'] ?? '' ) ? 'auto' : 'manual',
		'fields'      => array_values( array_intersect( HWE_ACCESS_FIELDS, (array) ( $raw['fields'] ?? array() ) ) ),
	);
}

/** Guarda la configuración de un ámbito (`null` la quita) y marca el acceso en uso. */
function hwe_access_save_scope_config( string $scope, ?array $config ): void {
	$all = get_option( HWE_ACCESS_SCOPES_OPTION, array() );
	$all = is_array( $all ) ? $all : array();
	if ( null === $config ) {
		unset( $all[ $scope ] );
	} else {
		$all[ $scope ] = $config;
		update_option( HWE_ACCESS_IN_USE_OPTION, 1, true );
	}
	update_option( HWE_ACCESS_SCOPES_OPTION, $all, true );
	if ( function_exists( 'do_action' ) ) {
		do_action( 'hwe_access_scope_saved', $scope, $config );
	}
}

/** Rango de exigencia de un requisito (para quedarse con el más exigente). */
function hwe_access_rank( string $requirement ): int {
	return array( 'session' => 1, 'grant' => 2 )[ $requirement ] ?? 0;
}

/**
 * Concesión de un usuario en un ámbito, o `null`.
 *
 * @return array{id:int,user_id:int,scope:string,status:string,data:array,reason:string,created_at:string,updated_at:string}|null
 */
function hwe_access_grant( int $user_id, string $scope ): ?array {
	if ( $user_id <= 0 ) {
		return null;
	}
	$cache = &$GLOBALS['hwe_access_grant_cache'];
	$cache = is_array( $cache ) ? $cache : array();
	$key   = $user_id . '|' . $scope;
	if ( array_key_exists( $key, $cache ) ) {
		return $cache[ $key ];
	}
	global $wpdb;
	$table = hwe_access_table();
	// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
	$row = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$table} WHERE user_id = %d AND scope = %s", $user_id, $scope ), ARRAY_A );
	$cache[ $key ] = is_array( $row ) ? hwe_access_row( $row ) : null;
	return $cache[ $key ];
}

/** Normaliza una fila de la tabla. */
function hwe_access_row( array $row ): array {
	$data = json_decode( (string) ( $row['data'] ?? '' ), true );
	return array(
		'id'         => (int) $row['id'],
		'user_id'    => (int) $row['user_id'],
		'scope'      => (string) $row['scope'],
		'status'     => (string) $row['status'],
		'data'       => is_array( $data ) ? $data : array(),
		'reason'     => (string) ( $row['reason'] ?? '' ),
		'created_at' => (string) $row['created_at'],
		'updated_at' => (string) $row['updated_at'],
	);
}

/** ¿Tiene el usuario una concesión APROBADA del ámbito? */
function hwe_access_has_grant( int $user_id, string $scope ): bool {
	$grant = hwe_access_grant( $user_id, $scope );
	return null !== $grant && 'approved' === $grant['status'];
}

/**
 * Valida los datos de una solicitud según los campos del ámbito. Devuelve los datos limpios o un
 * código de error estable.
 *
 * @param array<string,mixed> $input
 * @return array{ok:true,data:array<string,string>}|array{ok:false,error:string}
 */
function hwe_access_validate_request( array $config, array $input ): array {
	$data = array();
	if ( in_array( 'birthdate', $config['fields'], true ) ) {
		$birth = (string) ( $input['birthdate'] ?? '' );
		$date  = DateTimeImmutable::createFromFormat( '!Y-m-d', $birth );
		if ( ! $date || $date->format( 'Y-m-d' ) !== $birth ) {
			return array( 'ok' => false, 'error' => 'access_birthdate_invalid' );
		}
		$today = new DateTimeImmutable( 'today' );
		// `diff()->y` no tiene signo: una fecha futura daría una edad positiva.
		if ( $date > $today ) {
			return array( 'ok' => false, 'error' => 'access_birthdate_invalid' );
		}
		$age = (int) $date->diff( $today )->y;
		if ( $age < 18 ) {
			return array( 'ok' => false, 'error' => 'access_underage' );
		}
		$data['birthdate'] = $birth;
	}
	if ( in_array( 'declaration', $config['fields'], true ) ) {
		if ( true !== ( $input['declaration'] ?? null ) ) {
			return array( 'ok' => false, 'error' => 'access_declaration_required' );
		}
		$data['declaration'] = 'accepted';
	}
	return array( 'ok' => true, 'data' => $data );
}

/**
 * Registra o renueva la solicitud de un usuario. Aprobación automática si el ámbito la tiene.
 * Una concesión aprobada no se toca; una rechazada o revocada vuelve a pendiente, nunca a
 * aprobada sola.
 *
 * @param array<string,mixed> $input
 * @return array{ok:true,grant:array}|array{ok:false,error:string}
 */
function hwe_access_request( int $user_id, string $scope, array $input ): array {
	$config = hwe_access_scope_config( $scope );
	if ( $user_id <= 0 ) {
		return array( 'ok' => false, 'error' => 'access_session_required' );
	}
	if ( null === $config || 'grant' !== $config['requirement'] ) {
		return array( 'ok' => false, 'error' => 'access_not_required' );
	}
	$existing = hwe_access_grant( $user_id, $scope );
	if ( null !== $existing && 'approved' === $existing['status'] ) {
		return array( 'ok' => true, 'grant' => $existing );
	}
	$valid = hwe_access_validate_request( $config, $input );
	if ( ! $valid['ok'] ) {
		return $valid;
	}
	// Quien fue rechazado o revocado vuelve a revisión manual: la aprobación automática no
	// deshace una decisión del equipo.
	$decided = ( null !== $existing && in_array( $existing['status'], array( 'rejected', 'revoked' ), true ) )
		|| hwe_access_was_denied( $user_id, $scope );
	$status  = 'auto' === $config['approval'] && ! $decided ? 'approved' : 'pending';
	hwe_access_write( $user_id, $scope, $status, $valid['data'], '', 0 );
	hwe_access_log( $user_id, $scope, $status, 'approved' === $status ? 'auto' : '', 0 );
	hwe_access_forget_cache();
	$grant = hwe_access_grant_fresh( $user_id, $scope );
	do_action( 'hwe_access_requested', $user_id, $scope, $status );
	return array( 'ok' => true, 'grant' => $grant );
}

/**
 * Decide una concesión desde el panel: `approved`, `rejected` o `revoked`. Rechazar y revocar
 * exigen motivo.
 *
 * @return array{ok:true}|array{ok:false,error:string}
 */
function hwe_access_decide( int $user_id, string $scope, string $status, string $reason, int $decided_by ): array {
	if ( ! in_array( $status, array( 'approved', 'rejected', 'revoked' ), true ) ) {
		return array( 'ok' => false, 'error' => 'access_invalid_status' );
	}
	// Toda decisión tiene autor (y fecha, en el historial).
	if ( $decided_by <= 0 ) {
		return array( 'ok' => false, 'error' => 'access_decider_required' );
	}
	if ( 'approved' !== $status && '' === trim( $reason ) ) {
		return array( 'ok' => false, 'error' => 'access_reason_required' );
	}
	$existing = hwe_access_grant_fresh( $user_id, $scope );
	if ( null === $existing ) {
		return array( 'ok' => false, 'error' => 'access_not_found' );
	}
	hwe_access_write( $user_id, $scope, $status, $existing['data'], trim( $reason ), $decided_by );
	hwe_access_log( $user_id, $scope, $status, trim( $reason ), $decided_by );
	hwe_access_forget_cache();
	do_action( 'hwe_access_decided', $user_id, $scope, $status, $decided_by );
	return array( 'ok' => true );
}

/** Escribe (inserta o actualiza) la fila de un usuario y ámbito. */
function hwe_access_write( int $user_id, string $scope, string $status, array $data, string $reason, int $decided_by ): void {
	hwe_access_install();
	global $wpdb;
	$now   = gmdate( 'Y-m-d H:i:s' );
	$table = hwe_access_table();
	// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
	$wpdb->query(
		$wpdb->prepare(
			"INSERT INTO {$table} (user_id, scope, status, data, reason, decided_by, created_at, updated_at)
			VALUES (%d, %s, %s, %s, %s, %d, %s, %s)
			ON DUPLICATE KEY UPDATE status = VALUES(status), data = VALUES(data), reason = VALUES(reason),
				decided_by = VALUES(decided_by), updated_at = VALUES(updated_at)",
			$user_id,
			$scope,
			$status,
			(string) wp_json_encode( $data ),
			$reason,
			$decided_by,
			$now,
			$now
		)
	);
}

/**
 * Añade una entrada al historial: cada solicitud y cada decisión, con estado, motivo, autor
 * (0 = el sistema o el propio cliente) y fecha. Nunca se sobrescribe.
 */
function hwe_access_log( int $user_id, string $scope, string $status, string $reason, int $decided_by ): void {
	global $wpdb;
	$wpdb->insert(
		hwe_access_log_table(),
		array(
			'user_id'    => $user_id,
			'scope'      => $scope,
			'status'     => $status,
			'reason'     => $reason,
			'decided_by' => $decided_by,
			'created_at' => gmdate( 'Y-m-d H:i:s' ),
		)
	);
}

/**
 * Historial de un usuario (y ámbito, si se da), del más antiguo al más reciente.
 *
 * @return list<array<string,mixed>>
 */
function hwe_access_history( int $user_id, ?string $scope = null ): array {
	hwe_access_install();
	global $wpdb;
	$table = hwe_access_log_table();
	$sql   = null === $scope
		? $wpdb->prepare( "SELECT * FROM {$table} WHERE user_id = %d ORDER BY id ASC", $user_id ) // phpcs:ignore
		: $wpdb->prepare( "SELECT * FROM {$table} WHERE user_id = %d AND scope = %s ORDER BY id ASC", $user_id, $scope ); // phpcs:ignore
	$rows = $wpdb->get_results( $sql, ARRAY_A ); // phpcs:ignore
	return is_array( $rows ) ? $rows : array();
}

/** ¿Fue rechazado o revocado alguna vez en el ámbito? (historial: nunca se aprueba solo) */
function hwe_access_was_denied( int $user_id, string $scope ): bool {
	foreach ( hwe_access_history( $user_id, $scope ) as $entry ) {
		if ( in_array( (string) ( $entry['status'] ?? '' ), array( 'rejected', 'revoked' ), true ) ) {
			return true;
		}
	}
	return false;
}

/** Relee una concesión sin la caché de la petición. */
function hwe_access_grant_fresh( int $user_id, string $scope ): ?array {
	hwe_access_forget_cache();
	return hwe_access_grant( $user_id, $scope );
}

/** Vacía la caché por petición de concesiones (tras escribir). */
function hwe_access_forget_cache(): void {
	$GLOBALS['hwe_access_grant_cache'] = array();
}
