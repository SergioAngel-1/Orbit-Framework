<?php
/**
 * Plugin Name: HWE — Firma interna BFF ↔ WordPress (compartida)
 * Description: La comprobación con la que el BFF (Next.js) se identifica ante WordPress
 *              y la firma con la que WordPress llama al BFF: HMAC-SHA256 con
 *              `HWE_REVALIDATION_SECRET` sobre método, ruta, marca de tiempo, resumen del
 *              cuerpo y las cabeceras de confianza. El secreto no viaja.
 *              La usan la puerta de `hwe-bff-only.php`, `rate-limit.php`, el ámbito
 *              (`hwe-scope.php`) y `hwe_has_internal_secret()` de las rutas REST.
 * Author:      Sergio Jauregui
 * Version:     2.0.0
 *
 * EL FORMATO (v1; el mismo en `frontend/src/lib/security/internal-secret.ts`)
 * ---------------------------------------------------------------------------
 * Cabeceras:
 *   X-HWE-Timestamp           segundos Unix de la firma (ausente en la firma «sin hora», abajo)
 *   X-HWE-Content-SHA256      SHA-256 hex del cuerpo tal cual viaja ('' → e3b0…b855)
 *   X-HWE-Internal-Signature  `v1=` + HMAC-SHA256 hex del texto canónico
 * Texto canónico (líneas separadas por "\n"):
 *   HWE-HMAC-SHA256-V1
 *   <MÉTODO en mayúsculas>
 *   <ruta y consulta tal como se piden: REQUEST_URI>
 *   <marca de tiempo, o "-" sin hora>
 *   <SHA-256 hex del cuerpo>
 *   x-hwe-access-user:<valor>
 *   x-hwe-scope:<valor>
 *   x-hwe-scope-isolation:<valor>
 *   x-hwe-nonce:<valor>        (solo si viaja X-HWE-Nonce; desde la v2.20.1)
 * Las tres de confianza son las cabeceras en las que WordPress solo confía si llama el BFF: van
 * firmadas para que nadie pueda reutilizar una firma capturada cambiándolas. `X-HWE-Nonce`
 * (16–64 caracteres hex, aleatorios) hace única cada firma con hora: el BFF lo pone siempre; si
 * viaja, entra en el canónico (quitarlo o cambiarlo invalida la firma).
 *
 * Validez: ±HWE_INTERNAL_SIGNATURE_TOLERANCE segundos (300) entre la marca y el reloj de quien
 * comprueba; fuera, no sirve. Dentro de la ventana, una ESCRITURA firmada con hora (todo lo que
 * no es GET/HEAD ni una consulta GraphQL de solo lectura) se acepta una sola vez: la firma vista
 * se guarda (caché de objetos o transient) hasta que caduca, y una repetida se rechaza. Un
 * reintento legítimo lleva otro nonce y, por tanto, otra firma. Las lecturas no se registran.
 * Los relojes del BFF y de WordPress tienen que estar en hora (NTP): con más de 5 minutos de
 * deriva, todo responde como si no hubiera firma.
 *
 * Firma «sin hora» (sin X-HWE-Timestamp): la usa el BFF solo para las LECTURAS que guarda en la
 * caché de datos de Next, porque las cabeceras forman parte de su clave y una marca por petición
 * la anularía. Solo se acepta para una lectura: GET/HEAD de REST o una consulta GraphQL por POST
 * cuyo documento no tenga mutaciones ni suscripciones. Una ruta que entrega secretos puede
 * exigir la firma con hora: `hwe_has_internal_secret( $request, true )`.
 *
 * TRANSICIÓN (hasta la v2.21.0, y como tarde el 2027-03-31): sigue aceptándose la cabecera
 * antigua `X-HWE-Internal-Secret` con el secreto en claro, con un aviso en el log, para que un
 * despliegue a medias (WordPress nuevo y frontend viejo) o un script propio no se caigan. Se
 * apaga antes con `define( 'HWE_INTERNAL_LEGACY_SECRET', false );`.
 *
 * Sin `HWE_REVALIDATION_SECRET` definido, nadie puede identificarse: falla cerrado. Todas las
 * comparaciones son en tiempo constante (`hash_equals`).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** Ventana de validez de la marca de tiempo, en segundos, hacia atrás y hacia delante. */
const HWE_INTERNAL_SIGNATURE_TOLERANCE = 300;

/** Primera línea del texto canónico: versión del formato. */
const HWE_INTERNAL_SIGNATURE_SCHEME = 'HWE-HMAC-SHA256-V1';

/** Cabeceras de confianza que entran en la firma, en este orden. */
const HWE_INTERNAL_SIGNED_HEADERS = array( 'x-hwe-access-user', 'x-hwe-scope', 'x-hwe-scope-isolation' );

/**
 * Cabecera ANTIGUA con el secreto en claro, tal como la ve PHP en $_SERVER (transición).
 */
const HWE_BFF_ONLY_SERVER_KEY = 'HTTP_X_HWE_INTERNAL_SECRET';

/** El secreto esperado, o '' si no está definido (entonces nadie puede identificarse). */
function hwe_bff_only_expected_secret(): string {
	return defined( 'HWE_REVALIDATION_SECRET' ) ? trim( (string) HWE_REVALIDATION_SECRET ) : '';
}

/**
 * Registra un problema como máximo una vez por ventana, para que un fallo de
 * configuración no pase desapercibido (todo daría 404 sin explicación) ni inunde el log.
 */
function hwe_bff_only_log_throttled( string $key, string $message, int $window_seconds = 60 ): void {
	static $last = array();
	$now = time();
	if ( isset( $last[ $key ] ) && ( $now - $last[ $key ] ) < $window_seconds ) {
		return;
	}
	$last[ $key ] = $now;
	error_log( '[hwe] bff-only: ' . $message );
}

/** ¿Se acepta todavía la cabecera antigua con el secreto en claro? (transición, ver arriba) */
function hwe_internal_legacy_secret_enabled(): bool {
	if ( ! defined( 'HWE_INTERNAL_LEGACY_SECRET' ) ) {
		return true;
	}
	$value = HWE_INTERNAL_LEGACY_SECRET;
	if ( is_bool( $value ) ) {
		return $value;
	}
	// La misma regla que el frontend (`internal-secret.ts`): solo false/0/off/no la apagan. Así
	// el texto que Compose escribe en wp-config.php (`'${HWE_INTERNAL_LEGACY_SECRET:-true}'`)
	// significa lo mismo a los dos lados.
	return ! in_array( strtolower( trim( (string) $value ) ), array( 'false', '0', 'off', 'no' ), true );
}

/**
 * Texto canónico que se firma.
 *
 * @param array<string, string> $trust Cabeceras de confianza (nombre en minúsculas → valor).
 */
function hwe_internal_canonical( string $method, string $path, string $timestamp, string $content_sha, array $trust, string $nonce = '' ): string {
	$lines = array(
		HWE_INTERNAL_SIGNATURE_SCHEME,
		strtoupper( $method ),
		$path,
		'' === $timestamp ? '-' : $timestamp,
		strtolower( $content_sha ),
	);
	foreach ( HWE_INTERNAL_SIGNED_HEADERS as $name ) {
		$lines[] = $name . ':' . trim( (string) ( $trust[ $name ] ?? '' ) );
	}
	if ( '' !== $nonce ) {
		$lines[] = 'x-hwe-nonce:' . $nonce;
	}
	return implode( "\n", $lines );
}

/**
 * Cabeceras para que WordPress llame al BFF (revalidación, informes): firma CON hora.
 *
 * @return array<string, string> Vacío si no hay secreto (el BFF rechazará la llamada).
 */
function hwe_internal_signature_headers( string $method, string $url, string $body = '', ?int $now = null ): array {
	$key = hwe_bff_only_expected_secret();
	if ( '' === $key ) {
		return array();
	}
	$parts = parse_url( $url );
	$path  = ( is_array( $parts ) && isset( $parts['path'] ) && '' !== $parts['path'] ) ? $parts['path'] : '/';
	if ( is_array( $parts ) && isset( $parts['query'] ) && '' !== $parts['query'] ) {
		$path .= '?' . $parts['query'];
	}
	$timestamp = (string) ( $now ?? time() );
	$sha       = hash( 'sha256', $body );
	$nonce     = bin2hex( random_bytes( 16 ) );
	return array(
		'X-HWE-Timestamp'          => $timestamp,
		'X-HWE-Content-SHA256'     => $sha,
		'X-HWE-Nonce'              => $nonce,
		'X-HWE-Internal-Signature' => 'v1=' . hash_hmac( 'sha256', hwe_internal_canonical( $method, $path, $timestamp, $sha, array(), $nonce ), $key ),
	);
}

/**
 * Comprueba una firma. Función pura: todo lo que mira llega por parámetro.
 *
 * @param array{
 *   method: string,
 *   path: string,
 *   timestamp: ?string,
 *   content_sha: ?string,
 *   signature: ?string,
 *   body: ?string,
 *   trust?: array<string, string>,
 *   nonce?: ?string
 * } $req `body` null = no se puede leer (multipart): falla cerrado.
 * @return string 'timed' | 'untimed' si es válida; '' si no (el motivo, en $reason).
 */
function hwe_internal_signature_check( array $req, ?int $now = null, ?string &$reason = null ): string {
	$reason = '';
	$key    = hwe_bff_only_expected_secret();
	if ( '' === $key ) {
		$reason = 'no-secret';
		return '';
	}
	$signature = trim( (string) ( $req['signature'] ?? '' ) );
	$sha       = strtolower( trim( (string) ( $req['content_sha'] ?? '' ) ) );
	if ( ! preg_match( '/^v1=[0-9a-f]{64}$/', $signature ) || ! preg_match( '/^[0-9a-f]{64}$/', $sha ) ) {
		$reason = 'malformed';
		return '';
	}
	$nonce = trim( (string) ( $req['nonce'] ?? '' ) );
	if ( '' !== $nonce && ! preg_match( '/^[0-9a-f]{16,64}$/', $nonce ) ) {
		$reason = 'malformed';
		return '';
	}
	$timestamp = $req['timestamp'];
	$timed     = null !== $timestamp && '' !== trim( $timestamp );
	if ( $timed ) {
		$timestamp = trim( (string) $timestamp );
		if ( ! preg_match( '/^\d{1,12}$/', $timestamp ) ) {
			$reason = 'malformed';
			return '';
		}
		if ( abs( ( $now ?? time() ) - (int) $timestamp ) > HWE_INTERNAL_SIGNATURE_TOLERANCE ) {
			$reason = 'expired';
			return '';
		}
	}
	if ( null === $req['body'] ) {
		$reason = 'unreadable-body';
		return '';
	}
	if ( ! hash_equals( $sha, hash( 'sha256', $req['body'] ) ) ) {
		$reason = 'body';
		return '';
	}
	$expected = 'v1=' . hash_hmac(
		'sha256',
		hwe_internal_canonical( $req['method'], $req['path'], $timed ? (string) $timestamp : '', $sha, $req['trust'] ?? array(), $nonce ),
		$key
	);
	if ( ! hash_equals( $expected, $signature ) ) {
		$reason = 'signature';
		return '';
	}
	return $timed ? 'timed' : 'untimed';
}

/**
 * ¿Es este cuerpo GraphQL solo de lectura? (consultas; ninguna mutación ni suscripción)
 *
 * Con el analizador de WPGraphQL (graphql-php) se mira cada operación del documento; sin él,
 * vale una regla conservadora: ninguna aparición de `mutation`/`subscription`. El BFF solo usa
 * la firma sin hora con documentos que pasan la regla conservadora, así que los dos caminos
 * coinciden para lo que envía.
 */
function hwe_internal_graphql_is_read_only( string $body ): bool {
	$data = json_decode( $body, true );
	if ( ! is_array( $data ) ) {
		return false;
	}
	$items = array_is_list( $data ) ? $data : array( $data );
	if ( array() === $items ) {
		return false;
	}
	foreach ( $items as $item ) {
		$query = is_array( $item ) ? ( $item['query'] ?? null ) : null;
		if ( ! is_string( $query ) || '' === trim( $query ) ) {
			return false; // Sin documento (p. ej. consultas persistidas): no se puede comprobar.
		}
		if ( preg_match( '/\b(mutation|subscription)\b/i', $query ) ) {
			return false;
		}
		if ( class_exists( '\GraphQL\Language\Parser' ) ) {
			try {
				$document = \GraphQL\Language\Parser::parse( $query );
			} catch ( \Throwable $e ) {
				return false;
			}
			foreach ( $document->definitions as $definition ) {
				if ( $definition instanceof \GraphQL\Language\AST\OperationDefinitionNode && 'query' !== $definition->operation ) {
					return false;
				}
			}
		}
	}
	return true;
}

/**
 * Cuerpo crudo de la petición HTTP en curso (una vez por petición), o null si PHP no lo
 * expone: con `multipart/form-data` `php://input` llega vacío, y la firma no se podría
 * comprobar. Las llamadas internas van en JSON.
 */
function hwe_internal_raw_body(): ?string {
	static $body = false;
	if ( false !== $body ) {
		return $body;
	}
	$type = isset( $_SERVER['CONTENT_TYPE'] ) ? strtolower( (string) $_SERVER['CONTENT_TYPE'] ) : '';
	if ( str_starts_with( $type, 'multipart/form-data' ) ) {
		$body = null;
		return $body;
	}
	$read = file_get_contents( 'php://input' );
	$body = false === $read ? '' : $read;
	return $body;
}

/** Valor de una cabecera en $_SERVER (`X-HWE-Timestamp` → `HTTP_X_HWE_TIMESTAMP`), o null. */
function hwe_internal_server_header( string $name ): ?string {
	$key = 'HTTP_' . strtoupper( str_replace( '-', '_', $name ) );
	return isset( $_SERVER[ $key ] ) ? (string) wp_unslash( $_SERVER[ $key ] ) : null;
}

/**
 * Explica en el log, con límite, por qué se rechazó una firma (sin datos de la petición).
 */
function hwe_internal_log_rejection( string $reason ): void {
	$hints = array(
		'malformed'       => 'cabeceras de firma interna mal formadas.',
		'expired'         => 'firma interna fuera de la ventana de ' . HWE_INTERNAL_SIGNATURE_TOLERANCE . ' s: ¿están en hora los relojes del BFF y de WordPress (NTP)?',
		'unreadable-body' => 'firma interna sobre un cuerpo multipart/form-data, que PHP no expone: las llamadas internas van en JSON.',
		'body'            => 'el cuerpo no coincide con X-HWE-Content-SHA256 (¿lo reescribe un proxy?).',
		'signature'       => 'firma interna inválida: comprueba que HWE_REVALIDATION_SECRET coincide en el frontend y en WordPress, y que WORDPRESS_INTERNAL_API_URL llega a WordPress sin reescribir la ruta.',
		'untimed-write'   => 'firma sin hora en una petición que no es de lectura: rechazada.',
		'untimed-fresh'   => 'firma sin hora en una ruta que exige firma con hora: rechazada.',
		'untimed-user'    => 'firma sin hora con la identidad de un cliente (X-HWE-Access-User o Authorization: Bearer): rechazada.',
		'replay'          => 'escritura firmada repetida (misma firma ya usada dentro de su ventana): rechazada.',
		'method-override' => 'petición firmada con un método y reescrita a otro (?_method= o X-HTTP-Method-Override): rechazada.',
	);
	if ( isset( $hints[ $reason ] ) ) {
		hwe_bff_only_log_throttled( 'signature-' . $reason, $hints[ $reason ] );
	}
}

/** Aviso (con límite) de que alguien usa todavía la cabecera antigua con el secreto en claro. */
function hwe_internal_log_legacy(): void {
	hwe_bff_only_log_throttled(
		'legacy-secret',
		'llamada con la cabecera antigua X-HWE-Internal-Secret (secreto en claro): se acepta hasta la v2.21.0. '
		. 'El BFF del núcleo ya firma; si es un script propio, usa la firma (docs/UPGRADE.md §3.25).',
		3600
	);
}

/** Comparación de la cabecera antigua (transición): SHA-256 + hash_equals, sin delatar la longitud. */
function hwe_internal_legacy_matches( ?string $received ): bool {
	$expected = hwe_bff_only_expected_secret();
	$received = trim( (string) $received );
	if ( '' === $expected || '' === $received || ! hwe_internal_legacy_secret_enabled() ) {
		return false;
	}
	if ( hash_equals( hash( 'sha256', $expected ), hash( 'sha256', $received ) ) ) {
		hwe_internal_log_legacy();
		return true;
	}
	hwe_bff_only_log_throttled(
		'bad-secret',
		'secreto interno (cabecera antigua) inválido; si es el BFF, comprueba que HWE_REVALIDATION_SECRET '
		. 'coincide en el frontend y en WordPress.'
	);
	return false;
}

/**
 * ¿La petición HTTP en curso viene firmada por el BFF? Lee $_SERVER y el cuerpo crudo.
 *
 * Es la comprobación de la puerta (`hwe-bff-only.php`), del rate-limit y del ámbito; las rutas
 * REST usan `hwe_has_internal_secret()`, que aplica la misma regla sobre su `WP_REST_Request`.
 *
 * @param string|null $raw_body Cuerpo crudo (para pruebas); por defecto, `php://input`.
 */
function hwe_bff_only_has_valid_secret( ?string $raw_body = null ): bool {
	if ( '' === hwe_bff_only_expected_secret() ) {
		hwe_bff_only_log_throttled(
			'no-secret',
			'HWE_REVALIDATION_SECRET no está definido: GraphQL, la Store API y hwe/v1/auth|consent|loyalty|memberships '
			. 'solo atienden a WP-CLI, y las llamadas del BFF consumen el presupuesto de rate-limit por IP. '
			. 'Defínelo en wp-config.php con el mismo valor que el frontend.',
			3600
		);
		return false;
	}

	$signature = hwe_internal_server_header( 'X-HWE-Internal-Signature' );
	if ( null === $signature || '' === trim( $signature ) ) {
		return hwe_internal_legacy_matches( $_SERVER[ HWE_BFF_ONLY_SERVER_KEY ] ?? null );
	}

	$trust = array();
	foreach ( HWE_INTERNAL_SIGNED_HEADERS as $name ) {
		$trust[ $name ] = (string) hwe_internal_server_header( $name );
	}
	$method = isset( $_SERVER['REQUEST_METHOD'] ) ? (string) $_SERVER['REQUEST_METHOD'] : 'GET';
	$body   = null !== $raw_body ? $raw_body : hwe_internal_raw_body();
	$reason = '';
	$mode   = hwe_internal_signature_check(
		array(
			'method'      => $method,
			'path'        => isset( $_SERVER['REQUEST_URI'] ) ? (string) wp_unslash( $_SERVER['REQUEST_URI'] ) : '/',
			'timestamp'   => hwe_internal_server_header( 'X-HWE-Timestamp' ),
			'content_sha' => hwe_internal_server_header( 'X-HWE-Content-SHA256' ),
			'signature'   => $signature,
			'body'        => $body,
			'trust'       => $trust,
			'nonce'       => hwe_internal_server_header( 'X-HWE-Nonce' ),
		),
		null,
		$reason
	);
	if ( '' === $mode ) {
		hwe_internal_log_rejection( $reason );
		return false;
	}
	if ( 'untimed' === $mode && ! hwe_internal_untimed_read( $method, (string) $body ) ) {
		hwe_internal_log_rejection( 'untimed-write' );
		return false;
	}
	if ( 'untimed' === $mode && hwe_internal_carries_user( $trust['x-hwe-access-user'] ?? '', (string) hwe_internal_server_header( 'Authorization' ) ) ) {
		hwe_internal_log_rejection( 'untimed-user' );
		return false;
	}
	if ( 'timed' === $mode && ! hwe_internal_untimed_read( $method, (string) $body ) && ! hwe_internal_claim_signature( $signature ) ) {
		hwe_internal_log_rejection( 'replay' );
		return false;
	}
	return true;
}

/**
 * Anti-repetición de las escrituras firmadas con hora: registra la firma y dice si es la primera
 * vez que se ve. Dentro de la misma petición PHP la misma firma vale siempre (la comprueban la
 * puerta, el rate-limit, el ámbito y la ruta REST). Se guarda hasta que la firma caduca: el doble
 * de la ventana (una marca puede llegar adelantada) y un margen. Con caché de objetos persistente
 * (Redis) `wp_cache_add` es atómico; sin ella, un transient (en la base de datos; dos peticiones
 * idénticas exactamente a la vez podrían pasar las dos, que es lo que ya hacía sin registro).
 */
function hwe_internal_claim_signature( string $signature ): bool {
	// Las firmas ya aceptadas EN ESTA petición (un global, no un `static`, para que las pruebas
	// puedan simular una petición nueva).
	if ( ! isset( $GLOBALS['hwe_internal_claimed_signatures'] ) || ! is_array( $GLOBALS['hwe_internal_claimed_signatures'] ) ) {
		$GLOBALS['hwe_internal_claimed_signatures'] = array();
	}
	$claimed = &$GLOBALS['hwe_internal_claimed_signatures'];
	$id      = substr( hash( 'sha256', trim( $signature ) ), 0, 40 );
	if ( isset( $claimed[ $id ] ) ) {
		return true;
	}
	$ttl = 2 * HWE_INTERNAL_SIGNATURE_TOLERANCE + 60;
	$key = 'hwe_sig_' . $id;
	if ( function_exists( 'wp_using_ext_object_cache' ) && wp_using_ext_object_cache() && function_exists( 'wp_cache_add' ) ) {
		if ( ! wp_cache_add( $key, 1, 'hwe_internal_signature', $ttl ) ) {
			return false;
		}
	} elseif ( function_exists( 'get_transient' ) && function_exists( 'set_transient' ) ) {
		if ( false !== get_transient( $key ) ) {
			return false;
		}
		set_transient( $key, 1, $ttl );
	}
	$claimed[ $id ] = true;
	return true;
}

/**
 * ¿Lleva la petición la identidad de un cliente? (`X-HWE-Access-User` o un `Authorization:
 * Bearer`; las claves de Woo van en `Basic` y no cuentan). Una firma sin hora no caduca: con la
 * identidad de un cliente, capturada, se podría repetir para siempre. El BFF nunca la envía así.
 */
function hwe_internal_carries_user( string $access_user, string $authorization ): bool {
	return '' !== trim( $access_user ) || (bool) preg_match( '/^bearer\s+\S/i', trim( $authorization ) );
}

/**
 * ¿Una firma sin hora es aceptable para esta petición? Solo lecturas: GraphQL por POST con un
 * documento de solo lectura; fuera de GraphQL, GET o HEAD.
 */
function hwe_internal_untimed_read( string $method, string $body ): bool {
	$method = strtoupper( $method );
	$uri    = isset( $_SERVER['REQUEST_URI'] ) ? (string) $_SERVER['REQUEST_URI'] : '';
	$path   = (string) parse_url( $uri, PHP_URL_PATH );
	$query  = (string) parse_url( $uri, PHP_URL_QUERY );
	$graphql = (bool) preg_match( '#(?:^|/)graphql/?$#', $path )
		|| (bool) preg_match( '/(?:^|&)graphql(?:=|&|$)/', $query )
		|| ( function_exists( 'is_graphql_http_request' ) && is_graphql_http_request() );
	if ( $graphql ) {
		return 'POST' === $method && hwe_internal_graphql_is_read_only( $body );
	}
	return 'GET' === $method || 'HEAD' === $method;
}

/**
 * ¿La petición REST viene firmada por el BFF (server-to-server)? Es la comprobación de las
 * rutas que solo llama el BFF: APIs internas del Control Center, `hwe/v1/access`, módulos e
 * instancias (`permission_callback`). La firma y su ventana se explican en
 * `hwe-bff-secret.php`; aquí se aplican sobre el `WP_REST_Request` (sus cabeceras y su cuerpo).
 *
 * `$require_fresh`: la ruta entrega secretos y exige la firma CON hora (la «sin hora», que el
 * BFF usa para lecturas cacheables, no vale). Una firma sin hora solo vale para GET/HEAD. Si el
 * método de la petición REST no es el del transporte (`?_method=`, `X-HTTP-Method-Override`),
 * se rechaza: la firma no cubre el método con el que se ejecutaría la ruta.
 *
 * Durante la transición (hasta la v2.21.0) acepta también la cabecera antigua
 * `X-HWE-Internal-Secret`, con aviso en el log.
 */
function hwe_has_internal_secret( WP_REST_Request $request, bool $require_fresh = false ): bool {
	$signature = $request->get_header( 'x_hwe_internal_signature' );
	if ( ! is_string( $signature ) || '' === trim( $signature ) ) {
		$legacy = $request->get_header( 'x_hwe_internal_secret' );
		return is_string( $legacy ) && hwe_internal_legacy_matches( $legacy );
	}

	$trust = array();
	foreach ( HWE_INTERNAL_SIGNED_HEADERS as $name ) {
		$trust[ $name ] = (string) $request->get_header( str_replace( '-', '_', $name ) );
	}
	$method = isset( $_SERVER['REQUEST_METHOD'] ) ? (string) $_SERVER['REQUEST_METHOD'] : $request->get_method();
	// La firma cubre el método del transporte, pero la ruta se ejecuta con el de la petición REST,
	// al que WordPress ya aplicó `?_method=` y `X-HTTP-Method-Override`: si difieren, una lectura
	// firmada se convertiría en otra operación sin que nadie la haya firmado.
	if ( strtoupper( $method ) !== strtoupper( (string) $request->get_method() ) ) {
		hwe_internal_log_rejection( 'method-override' );
		return false;
	}
	$reason = '';
	$mode   = hwe_internal_signature_check(
		array(
			'method'      => $method,
			'path'        => isset( $_SERVER['REQUEST_URI'] ) ? (string) wp_unslash( $_SERVER['REQUEST_URI'] ) : '/',
			'timestamp'   => $request->get_header( 'x_hwe_timestamp' ),
			'content_sha' => $request->get_header( 'x_hwe_content_sha256' ),
			'signature'   => $signature,
			'body'        => (string) $request->get_body(),
			'trust'       => $trust,
			'nonce'       => $request->get_header( 'x_hwe_nonce' ),
		),
		null,
		$reason
	);
	if ( '' === $mode ) {
		hwe_internal_log_rejection( $reason );
		return false;
	}
	if ( 'untimed' === $mode ) {
		if ( $require_fresh ) {
			hwe_internal_log_rejection( 'untimed-fresh' );
			return false;
		}
		if ( ! in_array( strtoupper( $method ), array( 'GET', 'HEAD' ), true ) ) {
			hwe_internal_log_rejection( 'untimed-write' );
			return false;
		}
		if ( hwe_internal_carries_user( $trust['x-hwe-access-user'] ?? '', (string) $request->get_header( 'authorization' ) ) ) {
			hwe_internal_log_rejection( 'untimed-user' );
			return false;
		}
	}
	if ( 'timed' === $mode && ! in_array( strtoupper( $method ), array( 'GET', 'HEAD' ), true ) && ! hwe_internal_claim_signature( $signature ) ) {
		hwe_internal_log_rejection( 'replay' );
		return false;
	}
	return true;
}
