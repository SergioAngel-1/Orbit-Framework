<?php
/**
 * Una actividad del carrito: lo que pasó en UNA petición, listo para guardarse.
 *
 * `fromCart()` toma la instantánea de WooCommerce y `changesFor()` decide, sin tocar la base de
 * datos, qué columnas cambian en una fila existente.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Activity {

	/**
	 * @param string                                                                        $cartKey Clave seudónima del carrito.
	 * @param int                                                                           $at      Timestamp UTC.
	 * @param list<array{product_id:int,variation_id:int,quantity:int,total:float}> $items
	 * @param array<string,?string>|null                                                    $source  Ver `Signals::source()`.
	 */
	public function __construct(
		public string $cartKey,
		public int $at,
		public array $items = array(),
		public bool $hasCoupon = false,
		public string $currency = '',
		public bool $isCustomer = false,
		public ?string $device = null,
		public ?array $source = null,
		public bool $checkout = false,
		public ?int $orderId = null,
		public ?string $orderStatus = null,
		public string $scope = ''
	) {
	}

	/** Instantánea del carrito actual de WooCommerce. */
	public static function fromCart( string $sessionId, ?string $device, ?array $source ): self {
		$cart = WC()->cart;
		return new self(
			self::keyFor( $sessionId ),
			time(),
			self::items( $cart->get_cart() ),
			count( $cart->get_applied_coupons() ) > 0,
			(string) get_woocommerce_currency(),
			is_user_logged_in(),
			$device,
			$source,
			scope: self::currentScope()
		);
	}

	/** Tienda de la petición (tiendas por host); '' = la principal. */
	public static function currentScope(): string {
		return function_exists( 'hwe_request_scope' ) ? hwe_request_scope() : '';
	}

	/** Seudónimo de la sesión: sin las sales del sitio no se puede volver a ella. */
	public static function keyFor( string $sessionId ): string {
		return hash_hmac( 'sha256', $sessionId, wp_salt() );
	}

	/**
	 * Líneas por producto y variación. Dos líneas del mismo producto con datos distintos se suman:
	 * para el panel son el mismo producto. `line_total` ya lleva el descuento de los cupones.
	 *
	 * @param array<string,array<string,mixed>> $cart
	 * @return list<array{product_id:int,variation_id:int,quantity:int,total:float}>
	 */
	private static function items( array $cart ): array {
		$items = array();
		foreach ( $cart as $line ) {
			$product   = (int) ( $line['product_id'] ?? 0 );
			$variation = (int) ( $line['variation_id'] ?? 0 );
			$quantity  = (int) ceil( (float) ( $line['quantity'] ?? 0 ) );
			if ( $product <= 0 || $quantity <= 0 ) {
				continue;
			}
			$key             = $product . ':' . $variation;
			$items[ $key ] ??= array(
				'product_id'   => $product,
				'variation_id' => $variation,
				'quantity'     => 0,
				'total'        => 0.0,
			);
			$items[ $key ]['quantity'] += $quantity;
			$items[ $key ]['total']    += (float) ( $line['line_total'] ?? 0 ) + (float) ( $line['line_tax'] ?? 0 );
		}
		return array_values( $items );
	}

	public function hasProducts(): bool {
		return array() !== $this->items;
	}

	/**
	 * Columnas que cambian en `$row` por esta actividad.
	 *
	 * @param array<string,mixed> $row Fila de `hwe_carts`, abierta.
	 * @return array<string,mixed>
	 */
	public function changesFor( array $row ): array {
		$now     = gmdate( 'Y-m-d H:i:s', $this->at );
		$last    = (int) strtotime( $row['last_activity_at'] . ' UTC' );
		$changes = array(
			'last_activity_at' => gmdate( 'Y-m-d H:i:s', max( $last, $this->at ) ),
			'max_gap'          => max( (int) $row['max_gap'], $this->at - $last ),
		);

		if ( $this->isCustomer ) {
			$changes['is_customer'] = 1;
		}
		// Dispositivo y origen son los del INICIO del intento: solo se rellena lo que falte.
		if ( null !== $this->device && null === $row['device'] ) {
			$changes['device'] = $this->device;
		}
		if (
			null !== $this->source
			&& array() === array_filter( array_intersect_key( $row, $this->source ), 'is_string' )
		) {
			$changes += $this->source;
		}

		if ( ( $this->checkout || null !== $this->orderId ) && null === $row['checkout_at'] ) {
			$changes['checkout_at'] = $now;
		}
		if ( null !== $this->orderId ) {
			// Reintentar el pago reutiliza el mismo pedido: su fecha de creación no cambia.
			if ( (int) $row['order_id'] !== $this->orderId ) {
				$changes['order_id'] = $this->orderId;
				$changes['order_at'] = $now;
			}
			$changes['order_status'] = $this->orderStatus;
		}

		if ( $this->hasProducts() ) {
			$changes['has_coupon']  = (int) $this->hasCoupon;
			$changes['items_count'] = array_sum( array_column( $this->items, 'quantity' ) );
			$changes['value']       = number_format( array_sum( array_column( $this->items, 'total' ) ), 4, '.', '' );
			$changes['currency']    = $this->currency;
			$changes['emptied_at']  = null;
		} elseif ( null === $row['emptied_at'] ) {
			// Vaciado: se conserva la última instantánea con productos.
			$changes['emptied_at'] = $now;
		}

		return $changes;
	}
}
