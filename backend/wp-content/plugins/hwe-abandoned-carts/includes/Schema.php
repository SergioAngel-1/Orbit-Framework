<?php
/**
 * Tablas del módulo.
 *
 *  · `hwe_carts`: una fila por intento de compra. `open_key` vale lo mismo que `cart_key`
 *    mientras el intento está abierto y NULL al cerrarse; su índice ÚNICO es lo que impide dos
 *    filas abiertas del mismo carrito con peticiones simultáneas. Fechas en UTC.
 *  · `hwe_cart_items`: la última instantánea con productos, una fila por producto y variación.
 *
 * `scope` es la tienda del carrito (tiendas por host, `hwe_request_scope()`); '' es la principal. Se
 * fija al abrir la fila: no se podría deducir después.
 *
 * InnoDB explícito: la escritura usa transacciones y bloqueo de fila.
 *
 * La opción `hwe_abandoned_carts_since` guarda cuándo empezó el registro: el panel la necesita
 * para decir desde cuándo hay datos y no se puede deducir después.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Schema {

	/** Subirla vuelve a ejecutar `dbDelta` en la siguiente petición. */
	public const DB_VERSION        = '2';
	public const DB_VERSION_OPTION = 'hwe_abandoned_carts_db_version';
	public const SINCE_OPTION      = 'hwe_abandoned_carts_since';

	/** Presente = la instalación falló hace poco: no se repite en cada petición. */
	private const RETRY_TRANSIENT = 'hwe_abandoned_carts_install_failed';
	private const RETRY_AFTER     = 5 * MINUTE_IN_SECONDS;

	public static function register(): void {
		add_action( 'init', array( self::class, 'maybeInstall' ), 5 );
	}

	public static function cartsTable(): string {
		global $wpdb;
		return $wpdb->prefix . 'hwe_carts';
	}

	public static function itemsTable(): string {
		global $wpdb;
		return $wpdb->prefix . 'hwe_cart_items';
	}

	/** Momento (timestamp UTC) desde el que se registran carritos, o `null` si aún no se instaló. */
	public static function recordingSince(): ?int {
		$since = (int) get_option( self::SINCE_OPTION, 0 );
		return $since > 0 ? $since : null;
	}

	/** Corre en el `init` de cada petición: la versión va con autoload para no costar una consulta. */
	public static function maybeInstall(): void {
		if ( self::DB_VERSION === (string) get_option( self::DB_VERSION_OPTION, '' ) ) {
			return;
		}
		if ( false !== get_transient( self::RETRY_TRANSIENT ) ) {
			return;
		}

		if ( ! function_exists( 'dbDelta' ) ) {
			$upgrade = ABSPATH . 'wp-admin/includes/upgrade.php';
			if ( is_readable( $upgrade ) ) {
				require_once $upgrade;
			}
		}
		if ( ! function_exists( 'dbDelta' ) ) {
			error_log( '[hwe] abandoned-carts: no se pudo cargar dbDelta; las tablas se instalarán en la próxima petición.' );
			return;
		}

		dbDelta( self::sql() );

		// dbDelta no avisa de un fallo: sin comprobarlo, la versión quedaría guardada sin tablas y no
		// se volvería a intentar nunca.
		if ( ! self::tablesExist() ) {
			set_transient( self::RETRY_TRANSIENT, 1, self::RETRY_AFTER );
			error_log( '[hwe] abandoned-carts: no se pudieron crear las tablas; se reintentará en unos minutos.' );
			return;
		}

		if ( null === self::recordingSince() ) {
			update_option( self::SINCE_OPTION, time(), false );
		}
		update_option( self::DB_VERSION_OPTION, self::DB_VERSION, true );
	}

	private static function tablesExist(): bool {
		global $wpdb;
		foreach ( array( self::cartsTable(), self::itemsTable() ) as $table ) {
			if ( $table !== $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', array( $wpdb->esc_like( $table ) ) ) ) ) {
				return false;
			}
		}
		return true;
	}

	/** El SQL con el formato que exige dbDelta: un campo por línea y dos espacios tras PRIMARY KEY. */
	public static function sql(): string {
		global $wpdb;
		$charset = $wpdb->get_charset_collate();
		$carts   = self::cartsTable();
		$items   = self::itemsTable();

		return "CREATE TABLE {$carts} (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  cart_key char(64) NOT NULL,
  open_key char(64) DEFAULT NULL,
  scope varchar(40) NOT NULL DEFAULT '',
  created_at datetime NOT NULL,
  last_activity_at datetime NOT NULL,
  max_gap int(10) unsigned NOT NULL DEFAULT 0,
  checkout_at datetime DEFAULT NULL,
  order_at datetime DEFAULT NULL,
  order_id bigint(20) unsigned DEFAULT NULL,
  order_status varchar(32) DEFAULT NULL,
  purchased_at datetime DEFAULT NULL,
  emptied_at datetime DEFAULT NULL,
  excluded varchar(20) DEFAULT NULL,
  is_customer tinyint(1) NOT NULL DEFAULT 0,
  device varchar(10) DEFAULT NULL,
  source_type varchar(100) DEFAULT NULL,
  source varchar(100) DEFAULT NULL,
  medium varchar(100) DEFAULT NULL,
  campaign varchar(100) DEFAULT NULL,
  has_coupon tinyint(1) NOT NULL DEFAULT 0,
  items_count int(10) unsigned NOT NULL DEFAULT 0,
  value decimal(20,4) NOT NULL DEFAULT 0,
  currency varchar(3) NOT NULL DEFAULT '',
  PRIMARY KEY  (id),
  UNIQUE KEY open_key (open_key),
  KEY cart_key (cart_key),
  KEY created_at (created_at),
  KEY scope_created_at (scope,created_at),
  KEY last_activity_at (last_activity_at),
  KEY order_id (order_id)
) ENGINE=InnoDB {$charset};
CREATE TABLE {$items} (
  cart_id bigint(20) unsigned NOT NULL,
  product_id bigint(20) unsigned NOT NULL,
  variation_id bigint(20) unsigned NOT NULL DEFAULT 0,
  quantity int(10) unsigned NOT NULL,
  total decimal(20,4) NOT NULL DEFAULT 0,
  PRIMARY KEY  (cart_id,product_id,variation_id),
  KEY product_id (product_id)
) ENGINE=InnoDB {$charset};";
	}
}
