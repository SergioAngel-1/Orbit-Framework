<?php
/**
 * WooCommerce → Carritos abandonados: la pantalla de las cifras de `Metrics`.
 *
 * Tablas nativas de wp-admin. Cada barra repite un dato que ya está escrito a su lado, así que se
 * oculta a los lectores de pantalla; y cada porcentaje lleva su base («12 de 40»).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Panel {

	public const SLUG       = 'hwe-abandoned-carts';
	public const CAPABILITY = 'manage_woocommerce';

	private const PERIOD_ARG = 'period';
	private const SCOPE_ARG  = 'scope';

	private const SOURCE_TYPES = array(
		'utm'      => 'Campaña',
		'organic'  => 'Buscador',
		'referral' => 'Enlace desde otra web',
		'typein'   => 'Entrada directa',
	);

	public static function register(): void {
		// Después de que WooCommerce registre su menú.
		add_action( 'admin_menu', array( self::class, 'addMenu' ), 60 );
	}

	public static function addMenu(): void {
		add_submenu_page(
			'woocommerce',
			'Carritos abandonados',
			'Carritos abandonados',
			self::CAPABILITY,
			self::SLUG,
			array( self::class, 'render' )
		);
	}

	public static function render(): void {
		if ( ! current_user_can( self::CAPABILITY ) ) {
			return;
		}
		$days = isset( $_GET[ self::PERIOD_ARG ] ) ? absint( wp_unslash( $_GET[ self::PERIOD_ARG ] ) ) : HWE_Abandoned_Carts_Metrics::DEFAULT_DAYS; // phpcs:ignore WordPress.Security.NonceVerification

		// Tiendas por host. Sin el parámetro, todas; vacío, la principal.
		$asked = isset( $_GET[ self::SCOPE_ARG ] ) ? sanitize_text_field( wp_unslash( $_GET[ self::SCOPE_ARG ] ) ) : null; // phpcs:ignore WordPress.Security.NonceVerification

		// Todas las consultas antes de pintar: si una falla, no queda media pantalla.
		$metrics = null;
		$data    = HWE_Abandoned_Carts_Guard::run(
			'panel',
			static function () use ( $days, $asked, &$metrics ): array {
				$scopes  = HWE_Abandoned_Carts_Metrics::scopes();
				$metrics = HWE_Abandoned_Carts_Metrics::forSite( $days, in_array( $asked, $scopes, true ) ? $asked : null );
				$summary = $metrics->summary();
				return array(
					'scopes'   => $scopes,
					'summary'  => $summary,
					'weeks'    => $metrics->weeks(),
					'products' => $metrics->products(),
					'segments' => $metrics->segments(),
					'sources'  => $metrics->sources(),
					'times'    => $metrics->orderTimes(),
				);
			}
		);

		echo '<div class="wrap hwe-ac"><h1>Carritos abandonados</h1>';
		self::styles();
		if ( null === $data || null === $metrics ) {
			echo '<div class="notice notice-error inline"><p>No se pudieron leer las cifras. Recarga la página; si sigue igual, el motivo está en el registro de errores de WordPress.</p></div></div>';
			return;
		}

		self::periods( $metrics );
		self::scopes( $metrics, $data['scopes'] );
		self::intro( $metrics );
		$summary = $data['summary'];
		if ( 0 === $summary['carts'] ) {
			self::emptyState( $metrics );
		}
		echo '<div class="hwe-ac-blocks">';
		if ( $summary['carts'] > 0 ) {
			self::rate( $metrics, $summary );
			if ( $summary['tally']['total'] > 0 ) {
				self::funnel( $summary );
			}
		}
		self::weeks( $data['weeks'] );
		self::products( $data['products'] );
		if ( $summary['tally']['total'] > 0 ) {
			self::segments( $data['segments'] );
			self::sources( $data['sources'], $summary['tally']['total'] );
		}
		self::times( $data['times'] );
		if ( $summary['carts'] > 0 ) {
			self::outside( $summary );
		}
		echo '</div></div>';
	}

	// ------------------------------------------------------------------------
	//  Bloques
	// ------------------------------------------------------------------------

	private static function periods( HWE_Abandoned_Carts_Metrics $metrics ): void {
		$links = array();
		foreach ( HWE_Abandoned_Carts_Metrics::PERIODS as $days ) {
			$links[] = sprintf(
				'<li><a href="%s"%s>%s días</a></li>',
				esc_url( self::url( $days, $metrics->scope() ) ),
				$days === $metrics->days() ? ' class="current" aria-current="page"' : '',
				esc_html( number_format_i18n( $days ) )
			);
		}
		echo '<nav aria-label="Periodo"><ul class="subsubsub hwe-ac-periods">' . implode( '', $links ) . '</ul></nav>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Escapado arriba.
	}

	/**
	 * Selector de tienda (tiendas por host); con una sola no se pinta.
	 *
	 * @param list<string> $scopes
	 */
	private static function scopes( HWE_Abandoned_Carts_Metrics $metrics, array $scopes ): void {
		if ( count( $scopes ) < 2 ) {
			return;
		}
		$links = array();
		foreach ( array( null, ...$scopes ) as $scope ) {
			$links[] = sprintf(
				'<li><a href="%s"%s>%s</a></li>',
				esc_url( self::url( $metrics->days(), $scope ) ),
				$scope === $metrics->scope() ? ' class="current" aria-current="page"' : '',
				esc_html( null === $scope ? 'Todas las tiendas' : ( '' === $scope ? 'Tienda principal' : $scope ) )
			);
		}
		echo '<nav aria-label="Tienda"><ul class="subsubsub hwe-ac-periods">' . implode( '', $links ) . '</ul></nav>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Escapado arriba.
	}

	private static function url( int $days, ?string $scope ): string {
		$args = array( 'page' => self::SLUG, self::PERIOD_ARG => $days );
		if ( null !== $scope ) {
			$args[ self::SCOPE_ARG ] = $scope;
		}
		return add_query_arg( $args, admin_url( 'admin.php' ) );
	}

	private static function intro( HWE_Abandoned_Carts_Metrics $metrics ): void {
		printf(
			'<p class="description hwe-ac-intro">Carritos empezados del %1$s al %2$s. La tasa cuenta los que tienen al menos %3$s h, el tiempo sin actividad que hace falta para darlos por abandonados (se cambia en HWE Control Center → Carritos abandonados).</p>',
			esc_html( self::date( $metrics->from() ) ),
			esc_html( self::date( $metrics->now() ) ),
			esc_html( number_format_i18n( HWE_Abandoned_Carts_Settings::thresholdHours() ) )
		);
	}

	private static function emptyState( HWE_Abandoned_Carts_Metrics $metrics ): void {
		$since = $metrics->dataSince();
		printf(
			'<div class="notice notice-info inline"><p><strong>No hay carritos en este periodo.</strong> %s</p></div>',
			esc_html(
				null === $since
					? 'El registro empieza a contar en cuanto alguien añada un producto al carrito.'
					: sprintf( 'Hay datos desde el %s; los carritos anteriores no se pueden recuperar.', self::date( $since ) )
			)
		);
	}

	private static function rate( HWE_Abandoned_Carts_Metrics $metrics, array $summary ): void {
		$tally = $summary['tally'];
		self::block( 'Tasa de abandono' );
		if ( null === $tally['rate'] ) {
			echo '<p>Aún no hay tasa: ningún carrito de este periodo cuenta todavía.</p></section>';
			return;
		}

		printf(
			'<p class="hwe-ac-rate"><strong>%s</strong> <span>%s carritos no acabaron en compra.</span></p>',
			esc_html( self::percent( $tally['rate'] ) ),
			esc_html( self::base( $tally['abandoned'], $tally['total'] ) )
		);
		printf( '<p>%s</p>', esc_html( self::comparison( $metrics, $tally, $summary['previous'] ) ) );

		self::open( 'Detalle de la tasa', array( 'Dato', 'Cifra' ) );
		self::row( 'Valor abandonado', 'Productos con descuentos e impuestos, sin envío.', self::money( $summary['value'] ) );
		self::row(
			'Vaciados por el cliente',
			'De los abandonados, los que quedaron sin productos.',
			esc_html( self::share( $summary['emptied'], $tally['abandoned'] ) )
		);
		self::row(
			'Recuperados',
			sprintf( 'Compraron tras una pausa de %s h o más. Cuentan como compra.', number_format_i18n( HWE_Abandoned_Carts_Settings::thresholdHours() ) ),
			esc_html( self::share( $summary['recovered'], $tally['total'] ) )
		);
		self::close();
	}

	/** @param array{abandoned:int,total:int,rate:?float}|null $previous */
	private static function comparison( HWE_Abandoned_Carts_Metrics $metrics, array $tally, ?array $previous ): string {
		$days = number_format_i18n( $metrics->days() );
		if ( null === $previous ) {
			$since = $metrics->dataSince();
			return "Sin comparación con los {$days} días anteriores: "
				. ( null === $since ? 'el registro no los cubre.' : sprintf( 'solo hay datos desde el %s.', self::date( $since ) ) );
		}
		if ( null === $previous['rate'] ) {
			return "Sin comparación: en los {$days} días anteriores ningún carrito entra en la tasa.";
		}
		$detail = sprintf( '(%s, %s)', self::percent( $previous['rate'] ), self::base( $previous['abandoned'], $previous['total'] ) );
		// Se redondea igual que se enseña, o la resta de las dos cifras visibles no daría la diferencia.
		$points = round( $tally['rate'], 1 ) - round( $previous['rate'], 1 );
		if ( abs( $points ) < 0.05 ) {
			return "Igual que en los {$days} días anteriores {$detail}.";
		}
		return sprintf(
			'%s puntos %s que en los %s días anteriores %s.',
			number_format_i18n( abs( $points ), 1 ),
			$points > 0 ? 'más' : 'menos',
			$days,
			$detail
		);
	}

	private static function outside( array $summary ): void {
		$rows = array(
			'recent'           => array(
				'Recientes',
				sprintf( 'Empezados hace menos de %s h, hayan comprado o no.', number_format_i18n( HWE_Abandoned_Carts_Settings::thresholdHours() ) ),
			),
			'active'           => array( 'Activos', 'Empezados antes, pero todavía con movimiento.' ),
			'awaiting_payment' => array( 'En espera de pago', 'Pedido hecho que se cobra a mano.' ),
			'login'            => array( 'Descartados al iniciar sesión', 'Carritos de invitado que se perdieron al entrar en la cuenta. Si son muchos, pedir sesión está costando ventas.' ),
			'duplicate'        => array( 'Duplicados', 'La misma persona compró desde otro dispositivo.' ),
		);
		self::block( 'Carritos que no entran en la tasa' );
		self::open( 'Carritos que no entran en la tasa', array( 'Situación', 'Carritos' ) );
		foreach ( $rows as $key => [ $label, $help ] ) {
			self::row( $label, $help, esc_html( number_format_i18n( $summary['outside'][ $key ] ) ) );
		}
		self::close();
	}

	private static function funnel( array $summary ): void {
		$funnel = $summary['funnel'];
		$total  = $summary['tally']['total'];
		$left   = $total;
		self::block( 'En qué paso se pierden' );
		self::open( 'Embudo del carrito al pago', array( 'Paso', 'Carritos', 'No siguieron' ) );
		foreach (
			array(
				'no_checkout' => array( 'Con productos', 'no abrieron el checkout' ),
				'no_order'    => array( 'Abrieron el checkout', 'no crearon el pedido' ),
				'unpaid'      => array( 'Crearon el pedido', 'no lo pagaron' ),
			) as $key => [ $label, $lost ]
		) {
			printf(
				'<tr><th scope="row">%s</th><td class="hwe-ac-number">%s%s</td><td>%s</td></tr>',
				esc_html( $label ),
				esc_html( number_format_i18n( $left ) ),
				self::bar( $left, $total ), // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
				esc_html( 0 === $left ? '—' : self::share( $funnel[ $key ], $left ) . ' ' . $lost )
			);
			$left -= $funnel[ $key ];
		}
		printf(
			'<tr><th scope="row">Pagaron</th><td class="hwe-ac-number">%s%s</td><td>—</td></tr>',
			esc_html( number_format_i18n( $left ) ),
			self::bar( $left, $total ) // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
		);
		self::close();
	}

	private static function weeks( array $weeks ): void {
		if ( array() === $weeks ) {
			return;
		}
		self::block( 'Evolución por semanas' );
		printf(
			'<p class="description">Las últimas %s semanas como máximo, sea cual sea el periodo elegido. La más reciente, arriba.</p>',
			esc_html( number_format_i18n( HWE_Abandoned_Carts_Metrics::WEEKS ) )
		);
		self::open( 'Tasa de abandono por semana', array( 'Semana', 'Tasa de abandono' ) );
		foreach ( array_reverse( $weeks ) as $week ) {
			$notes = array();
			if ( $week['current'] ) {
				$notes[] = 'En curso: incompleta.';
			} elseif ( $week['provisional'] ) {
				$notes[] = 'Incompleta: sus últimos carritos aún no cuentan.';
			}
			if ( $week['partial'] ) {
				$notes[] = 'Incompleta: el registro no cubre toda la semana.';
			}
			self::rateRow(
				sprintf( '%s – %s', wp_date( 'j M', $week['from'] ), wp_date( 'j M', $week['to'] - 1 ) ),
				implode( ' ', $notes ),
				$week['tally']
			);
		}
		self::close();
	}

	private static function products( array $products ): void {
		if ( array() === $products ) {
			return;
		}
		self::block( 'Productos más abandonados' );
		printf(
			'<p class="description">Los %s que están en más carritos abandonados.</p>',
			esc_html( number_format_i18n( HWE_Abandoned_Carts_Metrics::TOP ) )
		);
		self::open( 'Productos más abandonados', array( 'Producto', 'Carritos', 'Unidades', 'Valor' ), 'hwe-ac-products' );
		foreach ( $products as $product ) {
			$name = '' === $product['name']
				? esc_html( 'Producto #' . $product['id'] )
				: sprintf(
					'<a href="%s">%s</a>',
					esc_url( admin_url( 'post.php?post=' . $product['id'] . '&action=edit' ) ),
					esc_html( $product['name'] )
				);
			printf(
				'<tr><th scope="row">%s</th><td class="hwe-ac-number">%s</td><td class="hwe-ac-number">%s</td><td class="hwe-ac-number">%s</td></tr>',
				$name, // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Escapado arriba.
				esc_html( number_format_i18n( $product['carts'] ) ),
				esc_html( number_format_i18n( $product['units'] ) ),
				self::money( $product['value'] ) // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
			);
		}
		self::close();
	}

	private static function segments( array $segments ): void {
		$labels = array(
			'device'   => array( 'Dispositivo', array( 'mobile' => 'Móvil', 'desktop' => 'Ordenador', '' => 'Sin dato' ) ),
			'customer' => array( 'Cliente', array( '0' => 'Invitado', '1' => 'Con cuenta' ) ),
			'coupon'   => array( 'Cupón', array( '0' => 'Sin cupón', '1' => 'Con cupón' ) ),
		);
		self::block( 'Quién abandona más' );
		self::open( 'Tasa de abandono por tipo de carrito', array( 'Grupo', 'Tasa de abandono' ) );
		foreach ( $labels as $segment => [ $title, $values ] ) {
			printf( '</tbody><tbody><tr class="hwe-ac-group"><th scope="rowgroup" colspan="2">%s</th></tr>', esc_html( $title ) );
			foreach ( $values as $key => $label ) {
				if ( isset( $segments[ $segment ][ $key ] ) ) {
					self::rateRow( $label, '', $segments[ $segment ][ $key ] );
				}
			}
		}
		self::close();
	}

	private static function sources( array $sources, int $total ): void {
		if ( array() === $sources['rows'] ) {
			return;
		}
		// El tipo lo pone la instancia en `cartSource`: sus nombres también.
		$types = (array) apply_filters( 'hwe_abandoned_carts_source_types', self::SOURCE_TYPES );
		self::block( 'De dónde venían' );
		printf(
			'<p class="description">Solo cubre a quien aceptó las cookies: %s de los carritos de la tasa. No representa a toda la tienda.</p>',
			esc_html( self::share( $sources['covered'], $total ) )
		);
		self::open( 'Tasa de abandono por origen', array( 'Origen', 'Tasa de abandono' ) );
		foreach ( $sources['rows'] as $source ) {
			$type   = (string) ( $types[ $source['type'] ] ?? $source['type'] );
			// En una entrada directa la fuente es un marcador técnico, no un sitio.
			$detail = 'typein' === $source['type'] ? '' : implode( ' / ', array_filter( array( $source['source'], $source['medium'] ), 'strlen' ) );
			self::rateRow( '' === $detail ? $type : $detail, '' === $detail ? '' : $type, $source['tally'] );
		}
		self::close();
	}

	private static function times( array $times ): void {
		if ( null === $times['median'] ) {
			return;
		}
		self::block( 'Cuánto tardan en hacer el pedido' );
		printf(
			'<p>La mitad de quienes compraron tardó <strong>%s</strong> o menos desde que empezó el carrito.</p>',
			esc_html( self::duration( $times['median'] ) )
		);
		self::open( 'Tiempo hasta crear el pedido', array( 'Tiempo', 'Compras' ) );
		foreach ( array( 'under_hour' => 'Menos de 1 hora', 'under_day' => 'De 1 a 24 horas', 'over_day' => 'Más de 24 horas' ) as $key => $label ) {
			printf(
				'<tr><th scope="row">%s</th><td>%s%s</td></tr>',
				esc_html( $label ),
				esc_html( self::share( $times[ $key ], $times['total'] ) ),
				self::bar( $times[ $key ], $times['total'] ) // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
			);
		}
		self::close();
	}

	// ------------------------------------------------------------------------
	//  Piezas
	// ------------------------------------------------------------------------

	/** Abre un bloque; lo cierra `close()`, porque todos acaban en su tabla. */
	private static function block( string $title ): void {
		printf( '<section><h2>%s</h2>', esc_html( $title ) );
	}

	/** @param list<string> $heads */
	private static function open( string $name, array $heads, string $class = '' ): void {
		printf( '<table class="widefat striped hwe-ac-table %s" aria-label="%s"><thead><tr>', esc_attr( $class ), esc_attr( $name ) );
		foreach ( $heads as $head ) {
			printf( '<th scope="col">%s</th>', esc_html( $head ) );
		}
		echo '</tr></thead><tbody>';
	}

	private static function close(): void {
		echo '</tbody></table></section>';
	}

	/** @param string $valueHtml Ya escapado. */
	private static function row( string $label, string $help, string $valueHtml ): void {
		printf(
			'<tr><th scope="row">%s%s</th><td>%s</td></tr>',
			esc_html( $label ),
			'' === $help ? '' : ' <span class="description">' . esc_html( $help ) . '</span>',
			$valueHtml // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
		);
	}

	/** @param array{abandoned:int,total:int,rate:?float} $tally */
	private static function rateRow( string $label, string $help, array $tally ): void {
		self::row(
			$label,
			$help,
			null === $tally['rate']
				? 'Ningún carrito en la tasa'
				: esc_html( self::share( $tally['abandoned'], $tally['total'] ) ) . self::bar( $tally['abandoned'], $tally['total'] )
		);
	}

	private static function bar( int $part, int $total ): string {
		return sprintf(
			'<span class="hwe-ac-bar" aria-hidden="true"><span style="width:%s%%"></span></span>',
			number_format( $total > 0 ? 100 * $part / $total : 0, 1, '.', '' )
		);
	}

	/** «12 de 40 (30,0 %)»; sin base, solo un guion. */
	private static function share( int $part, int $total ): string {
		return 0 === $total ? '—' : sprintf( '%s (%s)', self::base( $part, $total ), self::percent( 100 * $part / $total ) );
	}

	private static function base( int $part, int $total ): string {
		return sprintf( '%s de %s', number_format_i18n( $part ), number_format_i18n( $total ) );
	}

	private static function percent( float $rate ): string {
		return number_format_i18n( $rate, 1 ) . "\u{a0}%";
	}

	/**
	 * Importes, uno por moneda.
	 *
	 * @param array<string,float> $amounts
	 */
	private static function money( array $amounts ): string {
		return array() === $amounts ? '—' : implode(
			'<br>',
			array_map(
				static fn ( string $currency, float $amount ): string => wp_kses_post( wc_price( $amount, array( 'currency' => $currency ) ) )
					. ( count( $amounts ) > 1 ? ' ' . esc_html( $currency ) : '' ),
				array_keys( $amounts ),
				$amounts
			)
		);
	}

	private static function duration( int $seconds ): string {
		if ( $seconds < MINUTE_IN_SECONDS ) {
			return 'menos de 1 min';
		}
		$minutes = intdiv( $seconds, MINUTE_IN_SECONDS );
		if ( $minutes < 60 ) {
			return $minutes . ' min';
		}
		$hours = intdiv( $minutes, 60 );
		if ( $hours < 24 ) {
			return $hours . ' h' . ( $minutes % 60 > 0 ? ' ' . $minutes % 60 . ' min' : '' );
		}
		$days = intdiv( $hours, 24 );
		return $days . ( 1 === $days ? ' día' : ' días' ) . ( $hours % 24 > 0 ? ' ' . $hours % 24 . ' h' : '' );
	}

	private static function date( int $timestamp ): string {
		return (string) wp_date( (string) get_option( 'date_format', 'j F Y' ), $timestamp );
	}

	private static function styles(): void {
		echo '<style>
			/* El ancho que cuenta es el del contenido: el menú lateral de wp-admin puede estar plegado. */
			.hwe-ac { container-type: inline-size; }
			.hwe-ac-blocks { display: grid; grid-template-columns: minmax(0, 1fr); column-gap: 32px; }
			@container (min-width: 960px) {
				.hwe-ac-blocks { grid-template-columns: repeat(2, minmax(0, 760px)); }
			}
			.hwe-ac h2 { margin: 2em 0 .5em; }
			.hwe-ac-periods { float: none; margin: 8px 0; }
			.hwe-ac-periods li + li::before { content: "|"; margin: 0 4px 0 2px; color: #a7aaad; }
			.hwe-ac p { max-width: 70ch; }
			.hwe-ac-rate strong { margin-right: 6px; font-size: 28px; line-height: 1.2; font-variant-numeric: tabular-nums; }
			.hwe-ac-table { max-width: 760px; table-layout: fixed; }
			.hwe-ac-table th, .hwe-ac-table td { overflow-wrap: anywhere; vertical-align: top; }
			.hwe-ac-table tbody th { padding: 8px 10px; font-size: 13px; font-weight: 600; line-height: 1.5; text-align: left; }
			.hwe-ac-table tbody th .description { display: block; font-size: 13px; font-weight: 400; color: #50575e; }
			.hwe-ac-table td { font-variant-numeric: tabular-nums; }
			.hwe-ac-group th { background: #f0f0f1; }
			.hwe-ac-bar { display: block; height: 6px; max-width: 240px; margin-top: 6px; background: #dcdcde; }
			.hwe-ac-bar span { display: block; height: 100%; background: var(--wp-admin-theme-color, #2271b1); }
			.hwe-ac-products { table-layout: auto; }
			.hwe-ac-products thead th, .hwe-ac-products td { overflow-wrap: normal; }
			@media (forced-colors: active) {
				.hwe-ac-bar { border: 1px solid CanvasText; }
				.hwe-ac-bar span { background: Highlight; forced-color-adjust: none; }
			}
		</style>';
	}
}
