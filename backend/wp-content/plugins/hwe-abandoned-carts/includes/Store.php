<?php
/**
 * Acceso a las tablas del módulo. Todo fallo de SQL se convierte en excepción: quien llama
 * decide (en una petición de compra, `Guard`).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Store {

	public const EXCLUDED_LOGIN     = 'login';
	public const EXCLUDED_DUPLICATE = 'duplicate';

	/** Sin actividad durante este tiempo, el intento se cierra y el siguiente es otro. */
	public const STALE_AFTER = 30 * DAY_IN_SECONDS;

	/** Intentos ante un interbloqueo o una fila que se cierra entre la búsqueda y el bloqueo. */
	private const ATTEMPTS = 3;

	/**
	 * Guarda una actividad en la fila abierta del carrito, o abre una si hay productos.
	 *
	 * @return int|null Id de la fila; `null` si no había nada que registrar.
	 */
	public static function record( HWE_Abandoned_Carts_Activity $activity ): ?int {
		for ( $attempt = 1; ; $attempt++ ) {
			try {
				return self::attempt( $activity );
			} catch ( \RuntimeException $e ) {
				if ( $attempt >= self::ATTEMPTS ) {
					throw $e;
				}
			}
		}
	}

	/**
	 * La búsqueda va FUERA de la transacción, y dentro la primera sentencia siempre bloquea. Una
	 * lectura normal dentro fijaría la foto de los datos, y MariaDB (`innodb_snapshot_isolation`,
	 * activo por defecto desde la 11.6) rechaza después escribir una fila que otra petición cambió.
	 */
	private static function attempt( HWE_Abandoned_Carts_Activity $activity ): ?int {
		$carts = HWE_Abandoned_Carts_Schema::cartsTable();
		$open  = self::row( self::prepare( "SELECT id, last_activity_at FROM {$carts} WHERE open_key = %s", $activity->cartKey ) );

		if ( null !== $open && $activity->at - (int) strtotime( $open['last_activity_at'] . ' UTC' ) > self::STALE_AFTER ) {
			// Con su fecha en la condición: si otra petición la acaba de usar, ya no está caducada.
			self::query( self::prepare( "UPDATE {$carts} SET open_key = NULL WHERE id = %d AND last_activity_at = %s", (int) $open['id'], $open['last_activity_at'] ) );
			$open = null;
		}
		if ( null === $open && ! $activity->hasProducts() ) {
			return null;
		}
		return self::transaction( static fn (): int => self::write( $activity, null === $open ? null : (int) $open['id'] ) );
	}

	private static function write( HWE_Abandoned_Carts_Activity $activity, ?int $id ): int {
		global $wpdb;
		$carts = HWE_Abandoned_Carts_Schema::cartsTable();
		$items = HWE_Abandoned_Carts_Schema::itemsTable();

		if ( null === $id ) {
			// Si otra petición la abre a la vez, el índice único no deja insertar una segunda: esta
			// espera a que la otra confirme y sigue con su fila.
			$now = gmdate( 'Y-m-d H:i:s', $activity->at );
			self::query(
				self::prepare(
					"INSERT INTO {$carts} (cart_key, open_key, scope, created_at, last_activity_at) VALUES (%s, %s, %s, %s, %s) ON DUPLICATE KEY UPDATE open_key = VALUES(open_key)",
					$activity->cartKey,
					$activity->cartKey,
					$activity->scope,
					$now,
					$now
				)
			);
			$row = self::row( self::prepare( "SELECT * FROM {$carts} WHERE open_key = %s FOR UPDATE", $activity->cartKey ) );
		} else {
			$row = self::row( self::prepare( "SELECT * FROM {$carts} WHERE id = %d AND open_key = %s FOR UPDATE", $id, $activity->cartKey ) );
		}
		if ( null === $row ) {
			throw new \RuntimeException( 'la fila del carrito se cerró a la vez que se registraba.' );
		}

		$id = (int) $row['id'];
		self::check( $wpdb->update( $carts, $activity->changesFor( $row ), array( 'id' => $id ) ) );

		if ( $activity->hasProducts() ) {
			self::query( self::prepare( "DELETE FROM {$items} WHERE cart_id = %d", $id ) );
			$values = array();
			foreach ( $activity->items as $item ) {
				$values[] = self::prepare(
					'(%d, %d, %d, %d, %s)',
					$id,
					$item['product_id'],
					$item['variation_id'],
					$item['quantity'],
					number_format( $item['total'], 4, '.', '' )
				);
			}
			self::query( "INSERT INTO {$items} (cart_id, product_id, variation_id, quantity, total) VALUES " . implode( ', ', $values ) );
		}
		return $id;
	}

	/**
	 * Marca como excluida la fila abierta de un carrito y la cierra.
	 */
	public static function excludeOpen( string $cartKey, string $reason ): void {
		global $wpdb;
		self::check(
			$wpdb->update(
				HWE_Abandoned_Carts_Schema::cartsTable(),
				array( 'excluded' => $reason, 'open_key' => null ),
				array( 'open_key' => $cartKey )
			)
		);
	}

	/**
	 * Estado del último pedido de la fila; el de un pedido anterior del mismo intento no cuenta.
	 *
	 * «En espera» es un pedido hecho que se cobra a mano: la fila se cierra sin comprarse, para que
	 * lo siguiente que haga el cliente sea otro intento. El pago posterior la encuentra por la meta.
	 */
	public static function syncOrderStatus( int $cartId, int $orderId, string $status ): void {
		global $wpdb;
		$changes = array( 'order_status' => $status );
		if ( in_array( $status, HWE_Abandoned_Carts_Outcome::awaitingStatuses(), true ) ) {
			$changes['open_key'] = null;
		}
		self::check(
			$wpdb->update(
				HWE_Abandoned_Carts_Schema::cartsTable(),
				$changes,
				array( 'id' => $cartId, 'order_id' => $orderId )
			)
		);
	}

	/**
	 * Fija la compra y cierra la fila. Una fila excluida que acaba pagándose es una venta: deja
	 * de estar excluida.
	 *
	 * @return bool `false` si ya estaba comprada (o no existe).
	 */
	public static function markPurchased( int $cartId, int $at ): bool {
		$carts = HWE_Abandoned_Carts_Schema::cartsTable();
		return 1 === self::query(
			self::prepare(
				"UPDATE {$carts} SET purchased_at = %s, open_key = NULL, excluded = NULL WHERE id = %d AND purchased_at IS NULL",
				gmdate( 'Y-m-d H:i:s', $at ),
				$cartId
			)
		);
	}

	/**
	 * Excluye por duplicadas las filas sin compra de la misma tienda cuyo último pedido sea uno de
	 * los dados.
	 *
	 * Se cierran: si no, el siguiente carrito de ese dispositivo heredaría la exclusión.
	 *
	 * @param list<int> $orderIds
	 */
	public static function excludeDuplicates( int $purchasedCartId, string $scope, array $orderIds ): void {
		if ( array() === $orderIds ) {
			return;
		}
		$carts = HWE_Abandoned_Carts_Schema::cartsTable();
		$marks = implode( ',', array_fill( 0, count( $orderIds ), '%d' ) );
		self::query(
			self::prepare(
				"UPDATE {$carts} SET excluded = %s, open_key = NULL WHERE id <> %d AND purchased_at IS NULL AND excluded IS NULL AND scope = %s AND order_id IN ({$marks})",
				self::EXCLUDED_DUPLICATE,
				$purchasedCartId,
				$scope,
				...$orderIds
			)
		);
	}

	/**
	 * Borra un lote de carritos sin actividad desde `$before`.
	 *
	 * @return int Cuántos se borraron.
	 */
	public static function purgeBatch( int $before, int $limit ): int {
		$carts = HWE_Abandoned_Carts_Schema::cartsTable();
		$items = HWE_Abandoned_Carts_Schema::itemsTable();

		$ids = self::ids(
			self::prepare(
				"SELECT id FROM {$carts} WHERE last_activity_at < %s ORDER BY last_activity_at LIMIT %d",
				gmdate( 'Y-m-d H:i:s', $before ),
				$limit
			)
		);
		if ( array() === $ids ) {
			return 0;
		}
		$marks = implode( ',', array_fill( 0, count( $ids ), '%d' ) );
		self::query( self::prepare( "DELETE FROM {$items} WHERE cart_id IN ({$marks})", ...$ids ) );
		self::query( self::prepare( "DELETE FROM {$carts} WHERE id IN ({$marks})", ...$ids ) );
		return count( $ids );
	}

	/** @return list<int> Filas (abiertas o cerradas) de un carrito. */
	public static function idsByKey( string $cartKey ): array {
		$carts = HWE_Abandoned_Carts_Schema::cartsTable();
		return self::ids( self::prepare( "SELECT id FROM {$carts} WHERE cart_key = %s", $cartKey ) );
	}

	/**
	 * Corta el vínculo de una fila con la persona: clave aleatoria y sin pedido. Los totales quedan.
	 */
	public static function detach( int $cartId ): void {
		global $wpdb;
		self::check(
			$wpdb->update(
				HWE_Abandoned_Carts_Schema::cartsTable(),
				array( 'cart_key' => bin2hex( random_bytes( 32 ) ), 'open_key' => null, 'order_id' => null ),
				array( 'id' => $cartId )
			)
		);
	}

	// ------------------------------------------------------------------------
	//  Bajo nivel
	// ------------------------------------------------------------------------

	/** Los nombres de tabla son constantes del módulo; los valores van siempre como parámetros. */
	private static function prepare( string $sql, mixed ...$args ): string {
		global $wpdb;
		return (string) $wpdb->prepare( $sql, $args ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
	}

	/** @return array<string,mixed>|null */
	private static function row( string $sql ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $sql, 'ARRAY_A' );
		self::checkRead();
		return is_array( $row ) ? $row : null;
	}

	private static function transaction( callable $work ): mixed {
		global $wpdb;
		self::query( 'START TRANSACTION' );
		try {
			$result = $work();
			self::query( 'COMMIT' );
			return $result;
		} catch ( \Throwable $e ) {
			$wpdb->query( 'ROLLBACK' );
			throw $e;
		}
	}

	private static function query( string $sql ): int {
		global $wpdb;
		return self::check( $wpdb->query( $sql ) );
	}

	/** @return list<int> */
	private static function ids( string $sql ): array {
		global $wpdb;
		$ids = $wpdb->get_col( $sql );
		self::checkRead();
		return array_map( 'intval', (array) $ids );
	}

	/** Una lectura fallida de `$wpdb` devuelve vacío: solo `last_error` la distingue. */
	private static function checkRead(): void {
		global $wpdb;
		if ( '' !== (string) $wpdb->last_error ) {
			throw new \RuntimeException( 'fallo de base de datos: ' . $wpdb->last_error );
		}
	}

	private static function check( mixed $result ): int {
		if ( false === $result ) {
			global $wpdb;
			throw new \RuntimeException( 'fallo de base de datos: ' . $wpdb->last_error );
		}
		return (int) $result;
	}
}
