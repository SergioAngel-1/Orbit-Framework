<?php
/**
 * Del carrito al pedido y a la compra.
 *
 * El pedido guarda el id de su fila en la meta `_hwe_cart_id`; con ella, cualquier cambio de
 * estado —en la misma petición, por webhook o a mano desde wp-admin— encuentra su intento.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Orders {

	public const META = '_hwe_cart_id';

	/** Ventana en la que un pedido sin pagar del mismo correo es el mismo intento en otro dispositivo. */
	private const DUPLICATE_WINDOW = 7 * DAY_IN_SECONDS;

	public static function register(): void {
		// Prioridad tardía: otros módulos rechazan aquí un pedido lanzando una excepción, y ese no
		// llega a ser un pedido del cliente.
		add_action( 'woocommerce_store_api_checkout_order_processed', array( self::class, 'onOrderPlaced' ), 1000 );
		add_action( 'woocommerce_order_status_changed', array( self::class, 'onStatusChanged' ), 10, 4 );
	}

	/** @param mixed $order */
	public static function onOrderPlaced( $order ): void {
		HWE_Abandoned_Carts_Guard::run(
			'pedido creado',
			static function () use ( $order ): void {
				if ( ! $order instanceof \WC_Order ) {
					return;
				}
				$cartId = HWE_Abandoned_Carts_Recorder::placeOrder( (int) $order->get_id(), (string) $order->get_status() );
				if ( null === $cartId ) {
					return;
				}
				$order->update_meta_data( self::META, (string) $cartId );
				$order->save_meta_data();

				// Otro módulo pudo cobrarlo en este mismo hook, antes de que existiera la meta.
				self::syncStatus( $order, $cartId, (string) $order->get_status() );
			}
		);
	}

	/**
	 * @param mixed $orderId
	 * @param mixed $from
	 * @param mixed $to
	 * @param mixed $order
	 */
	public static function onStatusChanged( $orderId, $from, $to, $order = null ): void {
		HWE_Abandoned_Carts_Guard::run(
			'cambio de estado del pedido',
			static function () use ( $to, $order ): void {
				$cartId = $order instanceof \WC_Order ? (int) $order->get_meta( self::META ) : 0;
				if ( $cartId > 0 ) {
					self::syncStatus( $order, $cartId, (string) $to );
				}
			}
		);
	}

	private static function syncStatus( \WC_Order $order, int $cartId, string $status ): void {
		HWE_Abandoned_Carts_Store::syncOrderStatus( $cartId, (int) $order->get_id(), $status );

		if (
			in_array( $status, wc_get_is_paid_statuses(), true )
			&& HWE_Abandoned_Carts_Store::markPurchased( $cartId, time() )
		) {
			// La tienda es la del pedido: el webhook de pago no trae ninguna.
			$scope = function_exists( 'hwe_scope_of_order' ) ? hwe_scope_of_order( $order ) : '';
			HWE_Abandoned_Carts_Store::excludeDuplicates( $cartId, $scope, self::recentOrdersOfSameBuyer( $order ) );
		}
	}

	/**
	 * Los demás pedidos recientes con el mismo correo de facturación. `wc_get_orders` sirve igual
	 * con HPOS y con los pedidos en `posts`; el correo no se copia al registro.
	 *
	 * @return list<int>
	 */
	private static function recentOrdersOfSameBuyer( \WC_Order $order ): array {
		$email = (string) $order->get_billing_email();
		if ( '' === $email ) {
			return array();
		}
		$ids = wc_get_orders(
			array(
				'type'          => 'shop_order',
				'billing_email' => $email,
				'date_created'  => '>=' . ( time() - self::DUPLICATE_WINDOW ),
				'limit'         => -1,
				'return'        => 'ids',
			)
		);
		return array_values( array_diff( array_map( 'intval', (array) $ids ), array( (int) $order->get_id() ) ) );
	}
}
