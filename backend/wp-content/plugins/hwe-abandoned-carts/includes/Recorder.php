<?php
/**
 * El grabador: durante la petición solo MARCA; escribe una vez, al final.
 *
 * Los hooks del carrito se escuchan solo dentro de una petición de ESCRITURA de la Store API
 * (`/cart/*`, `/checkout`): WooCommerce dispara algunos también al leer —normaliza cantidades,
 * suelta un cupón que ya no vale— y una lectura no debe escribir. La única lectura que escribe
 * es la del BFF con `X-HWE-Cart-Event`.
 *
 * La escritura va en `shutdown` con prioridad 30: la sesión de WooCommerce se guarda en ese
 * mismo hook con prioridad 20, así que ni un error fatal aquí puede perder el carrito, y la
 * respuesta ya se ha generado. La excepción es el pedido (`placeOrder()`): se escribe en el acto
 * porque WooCommerce vacía el carrito y puede cambiar el estado del pedido —efectivo— antes de
 * que la petición termine.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Recorder {

	private const WRITE_ROUTES = '#^/wc/store(?:/v\d+)?/(?:cart|checkout)(?:/|$)#';
	private const CART_ROUTE   = '#^/wc/store(?:/v\d+)?/cart$#';

	private const FLUSH_PRIORITY = 30;

	/** Prefijo de las sesiones de invitado de WooCommerce. */
	private const GUEST_PREFIX = 't_';

	/** Dentro de una petición de escritura de la Store API. */
	private static bool $listening = false;
	private static bool $changed   = false;
	private static ?string $event  = null;
	private static ?string $device = null;
	/** @var array<string,?string>|null */
	private static ?array $source   = null;
	private static bool $scheduled = false;
	/** `false` en una tienda por host sin permiso de medición. */
	private static bool $measured  = true;

	public static function register(): void {
		add_filter( 'rest_request_before_callbacks', array( self::class, 'onRequestStart' ), 10, 3 );
		add_filter( 'rest_request_after_callbacks', array( self::class, 'onRequestEnd' ), 10, 3 );

		foreach (
			array(
				'woocommerce_add_to_cart',
				'woocommerce_cart_item_removed',
				'woocommerce_cart_item_restored',
				'woocommerce_cart_item_set_quantity',
				'woocommerce_applied_coupon',
				'woocommerce_removed_coupon',
			) as $hook
		) {
			add_action( $hook, array( self::class, 'markChanged' ), 10, 0 );
		}
		// Antes de vaciar, y no después: vaciar un carrito ya vacío no es una actividad.
		add_action( 'woocommerce_before_cart_emptied', array( self::class, 'markEmptied' ), 10, 0 );
	}

	/**
	 * @param mixed $response
	 * @param mixed $handler
	 * @param mixed $request
	 * @return mixed La respuesta, sin tocar.
	 */
	public static function onRequestStart( $response, $handler = null, $request = null ) {
		HWE_Abandoned_Carts_Guard::run(
			'inicio de la petición',
			static function () use ( $request ): void {
				self::$listening = $request instanceof \WP_REST_Request
					&& 'GET' !== $request->get_method()
					&& 1 === preg_match( self::WRITE_ROUTES, $request->get_route() );
				if ( self::$listening ) {
					self::readSignals( $request );
				}
			}
		);
		return $response;
	}

	/**
	 * @param mixed $response
	 * @param mixed $handler
	 * @param mixed $request
	 * @return mixed La respuesta, sin tocar.
	 */
	public static function onRequestEnd( $response, $handler = null, $request = null ) {
		HWE_Abandoned_Carts_Guard::run(
			'fin de la petición',
			static function () use ( $response, $request ): void {
				self::$listening = false;
				if (
					! $request instanceof \WP_REST_Request
					|| 'GET' !== $request->get_method()
					|| is_wp_error( $response )
					|| 1 !== preg_match( self::CART_ROUTE, $request->get_route() )
				) {
					return;
				}
				$event = HWE_Abandoned_Carts_Signals::event( $request );
				if ( null !== $event ) {
					self::$event = $event;
					self::readSignals( $request );
					self::scheduleFlush();
				}
			}
		);
		return $response;
	}

	public static function markChanged(): void {
		if ( self::$listening ) {
			self::$changed = true;
			self::scheduleFlush();
		}
	}

	public static function markEmptied(): void {
		HWE_Abandoned_Carts_Guard::run(
			'vaciado del carrito',
			static function (): void {
				if ( self::$listening && array() !== WC()->cart->get_cart() ) {
					self::markChanged();
				}
			}
		);
	}

	/**
	 * Registra la creación del pedido con el carrito todavía lleno.
	 *
	 * Desde aquí la petición deja de escuchar: el vaciado que viene después lo hace WooCommerce,
	 * no el cliente.
	 *
	 * @return int|null Id de la fila, o `null` si este carrito no se registra.
	 */
	public static function placeOrder( int $orderId, string $status ): ?int {
		self::$listening = false;
		self::$changed   = false;

		$session = self::sessionId();
		if ( '' === $session || ! self::isTracked() ) {
			return null;
		}
		$activity              = HWE_Abandoned_Carts_Activity::fromCart( $session, self::$device, self::$source );
		$activity->orderId     = $orderId;
		$activity->orderStatus = $status;
		return HWE_Abandoned_Carts_Store::record( $activity );
	}

	/** Callback de `shutdown`: la única escritura de la petición. */
	public static function flush(): void {
		$event           = self::$event;
		$changed         = self::$changed;
		self::$event     = null;
		self::$changed   = false;
		self::$scheduled = false;

		if ( null === $event && ! $changed ) {
			return;
		}
		HWE_Abandoned_Carts_Guard::run(
			'registro del carrito',
			static function () use ( $event ): void {
				$session = self::sessionId();
				if ( '' === $session ) {
					return;
				}
				if ( HWE_Abandoned_Carts_Signals::EVENT_DISCARDED === $event ) {
					// Con el carrito vacío no se descarta nada: si lo vació un pedido sin pagar, ese
					// pedido sigue vivo (la cuenta puede reclamarlo) y su abandono es real.
					if ( str_starts_with( $session, self::GUEST_PREFIX ) && array() !== WC()->cart->get_cart() ) {
						HWE_Abandoned_Carts_Store::excludeOpen(
							HWE_Abandoned_Carts_Activity::keyFor( $session ),
							HWE_Abandoned_Carts_Store::EXCLUDED_LOGIN
						);
					}
					return;
				}
				if ( ! self::isTracked() ) {
					return;
				}
				$activity           = HWE_Abandoned_Carts_Activity::fromCart( $session, self::$device, self::$source );
				$activity->checkout = HWE_Abandoned_Carts_Signals::EVENT_CHECKOUT === $event;
				// Abrir el checkout con el carrito vacío no es una actividad (ni un vaciado).
				if ( $activity->checkout && ! $activity->hasProducts() ) {
					return;
				}
				HWE_Abandoned_Carts_Store::record( $activity );
			}
		);
	}

	private static function scheduleFlush(): void {
		if ( ! self::$scheduled ) {
			self::$scheduled = true;
			add_action( 'shutdown', array( self::class, 'flush' ), self::FLUSH_PRIORITY );
		}
	}

	private static function readSignals( \WP_REST_Request $request ): void {
		self::$measured = HWE_Abandoned_Carts_Signals::measured( $request, HWE_Abandoned_Carts_Activity::currentScope() );
		self::$device   = HWE_Abandoned_Carts_Signals::device( $request );
		self::$source   = HWE_Abandoned_Carts_Signals::source( $request );
	}

	private static function sessionId(): string {
		$session = WC()->session ?? null;
		return is_object( $session ) && is_object( WC()->cart ?? null ) ? (string) $session->get_customer_id() : '';
	}

	/**
	 * ¿Se registra el carrito de esta petición? Las pruebas de quien administra la tienda no son
	 * carritos de clientes. La instancia puede dejar fuera otros (cuentas de prueba, mayoristas…)
	 * con `hwe_abandoned_carts_track`; el filtro solo quita.
	 */
	private static function isTracked(): bool {
		return self::$measured
			&& ! current_user_can( 'manage_woocommerce' )
			&& true === apply_filters( 'hwe_abandoned_carts_track', true, get_current_user_id(), HWE_Abandoned_Carts_Activity::currentScope() );
	}
}
