<?php
/**
 * Rutas REST del acceso por concesión (`hwe-access.php`), solo para el BFF (secreto interno y
 * `hwe-bff-only.php`). El BFF manda el `user_id` de la sesión que ya verificó.
 *
 *   GET  /hwe/v1/access/<ámbito>?user_id=N  → estado de la página de acceso
 *   POST /hwe/v1/access/<ámbito>            → solicitar el acceso (`user_id` + campos)
 */

defined( 'ABSPATH' ) || exit;

/** Estado público de la página de acceso de un ámbito para un usuario. */
function hwe_access_status_payload( string $scope, int $user_id ): array {
	$config = hwe_access_scope_config( $scope );
	$grant  = $user_id > 0 ? hwe_access_grant( $user_id, $scope ) : null;
	$status = null === $grant ? 'none' : $grant['status'];
	return array(
		'scope'       => $scope,
		'requirement' => null === $config ? null : $config['requirement'],
		'approval'    => null === $config ? null : $config['approval'],
		'fields'      => null === $config ? array() : $config['fields'],
		'signed_in'   => $user_id > 0,
		'status'      => $status,
		// El motivo solo se enseña al interesado y solo si lo rechazaron o se lo retiraron.
		'reason'      => in_array( $status, array( 'rejected', 'revoked' ), true ) ? $grant['reason'] : null,
	);
}

function hwe_access_rest_permission( $request ) {
	return function_exists( 'hwe_has_internal_secret' ) && hwe_has_internal_secret( $request );
}

function hwe_access_rest_scope( $request ): ?string {
	$scope = (string) $request->get_param( 'scope' );
	return hwe_scope_is_valid_id( $scope ) ? $scope : null;
}

function hwe_access_rest_status( $request ) {
	$scope = hwe_access_rest_scope( $request );
	if ( null === $scope ) {
		return new WP_REST_Response( array( 'error' => 'invalid_request' ), 400 );
	}
	return new WP_REST_Response( hwe_access_status_payload( $scope, max( 0, (int) $request->get_param( 'user_id' ) ) ), 200 );
}

function hwe_access_rest_request( $request ) {
	$scope   = hwe_access_rest_scope( $request );
	$user_id = max( 0, (int) $request->get_param( 'user_id' ) );
	if ( null === $scope ) {
		return new WP_REST_Response( array( 'error' => 'invalid_request' ), 400 );
	}
	$input  = array(
		'birthdate'   => (string) $request->get_param( 'birthdate' ),
		'declaration' => true === $request->get_param( 'declaration' ),
	);
	$result = hwe_access_request( $user_id, $scope, $input );
	if ( ! $result['ok'] ) {
		$status = 'access_session_required' === $result['error'] ? 401 : 422;
		return new WP_REST_Response( array( 'error' => $result['error'] ), $status );
	}
	return new WP_REST_Response( hwe_access_status_payload( $scope, $user_id ), 200 );
}

if ( function_exists( 'add_action' ) ) {
	add_action(
		'rest_api_init',
		static function (): void {
			register_rest_route(
				'hwe/v1',
				'/access/(?P<scope>[a-z][a-z0-9-]{0,39})',
				array(
					array(
						'methods'             => 'GET',
						'callback'            => 'hwe_access_rest_status',
						'permission_callback' => 'hwe_access_rest_permission',
					),
					array(
						'methods'             => 'POST',
						'callback'            => 'hwe_access_rest_request',
						'permission_callback' => 'hwe_access_rest_permission',
					),
				)
			);
		}
	);
}
