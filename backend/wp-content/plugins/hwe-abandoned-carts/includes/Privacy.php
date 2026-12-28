<?php
/**
 * Privacidad. El registro no guarda datos personales, pero dos cosas lo unen a una persona: la
 * clave de su carrito (deriva de su id de cliente) y el pedido. Al borrar la cuenta o atender una
 * supresión se cortan las dos, en la fila y en la meta del pedido; los totales se conservan.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Privacy {

	public const ERASER_ID = 'hwe-abandoned-carts';

	private const ORDERS_PER_PAGE = 50;

	public static function register(): void {
		// Después de los demás para poder ponerse el PRIMERO de la lista: el eliminador de
		// WooCommerce puede borrar el correo de los pedidos, que es como se encuentran.
		add_filter( 'wp_privacy_personal_data_erasers', array( self::class, 'registerEraser' ), 1000 );
		add_action( 'delete_user', array( self::class, 'onDeleteUser' ) );
	}

	/**
	 * @param array<string,array<string,mixed>> $erasers
	 * @return array<string,array<string,mixed>>
	 */
	public static function registerEraser( array $erasers ): array {
		return array(
			self::ERASER_ID => array(
				'eraser_friendly_name' => 'Carritos abandonados',
				'callback'             => array( self::class, 'erasePersonalData' ),
			),
		) + $erasers;
	}

	/**
	 * @return array{items_removed:bool,items_retained:bool,messages:list<string>,done:bool}
	 */
	public static function erasePersonalData( string $email, int $page = 1 ): array {
		$user   = get_user_by( 'email', $email );
		$result = HWE_Abandoned_Carts_Guard::run(
			'supresión de datos',
			static fn (): array => self::detachPage( $user ? (int) $user->ID : 0, $email, max( 1, $page ) )
		);

		if ( null === $result ) {
			return array(
				'items_removed'  => false,
				'items_retained' => true,
				'messages'       => array( 'No se pudo desvincular el registro de carritos de esta persona. Revisa el log y repite la solicitud.' ),
				'done'           => true,
			);
		}
		return array(
			'items_removed'  => $result['detached'] > 0,
			'items_retained' => false,
			'messages'       => array(),
			'done'           => $result['done'],
		);
	}

	/** Corre en `delete_user`, cuando los pedidos aún conservan el id del cliente. */
	public static function onDeleteUser( mixed $userId ): void {
		HWE_Abandoned_Carts_Guard::run(
			'borrado de cuenta',
			static function () use ( $userId ): void {
				$page = 1;
				do {
					$result = self::detachPage( (int) $userId, '', $page++ );
				} while ( ! $result['done'] );
			}
		);
	}

	/**
	 * Desvincula las filas de una página de pedidos y, en la primera, las del carrito de la cuenta.
	 *
	 * Los pedidos se recorren enteros, sin filtrar por la meta: así la paginación no se mueve al
	 * ir borrándola, y se alcanzan también los pedidos anteriores de un intento con varios.
	 *
	 * @return array{detached:int,done:bool}
	 */
	private static function detachPage( int $userId, string $email, int $page ): array {
		$detached = array();
		if ( 1 === $page && $userId > 0 ) {
			$detached = HWE_Abandoned_Carts_Store::idsByKey( HWE_Abandoned_Carts_Activity::keyFor( (string) $userId ) );
			array_map( array( HWE_Abandoned_Carts_Store::class, 'detach' ), $detached );
		}

		$customer = array_values( array_filter( array( $email, $userId ) ) );
		$orders   = array() === $customer ? array() : wc_get_orders(
			array(
				'type'     => 'shop_order',
				'customer' => $customer,
				'limit'    => self::ORDERS_PER_PAGE,
				'page'     => $page,
				'orderby'  => 'ID',
				'order'    => 'ASC',
			)
		);
		foreach ( $orders as $order ) {
			$cartId = (int) $order->get_meta( HWE_Abandoned_Carts_Orders::META );
			if ( $cartId > 0 ) {
				// Primero la fila: si falla, la meta sigue ahí para encontrarla al repetir.
				HWE_Abandoned_Carts_Store::detach( $cartId );
				$order->delete_meta_data( HWE_Abandoned_Carts_Orders::META );
				$order->save_meta_data();
				$detached[] = $cartId;
			}
		}
		return array(
			'detached' => count( array_unique( $detached ) ),
			'done'     => count( $orders ) < self::ORDERS_PER_PAGE,
		);
	}
}
