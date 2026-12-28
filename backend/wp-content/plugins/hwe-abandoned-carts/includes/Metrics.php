<?php
/**
 * Las cifras del panel. Todo se agrega en la base de datos, acotado por `created_at`: a PHP solo
 * llegan totales.
 *
 * El periodo se cuenta por la fecha de INICIO del carrito. Los días y las semanas empiezan a
 * medianoche en la zona del sitio; las fechas guardadas son UTC, así que los cortes se calculan
 * aquí y viajan a SQL ya convertidos (no depende de las tablas de zonas horarias de MySQL).
 *
 * Solo entran en la tasa, y en todo lo que sale de ella, los carritos empezados hace al menos el
 * umbral (`cutoff()`). Una compra se conoce al momento y un abandono tarda ese umbral: sin el corte,
 * los últimos días contarían compras sin sus abandonos y la tasa saldría baja.
 *
 * Con tiendas por host se puede mirar una sola (`$scope`); `null` las suma todas.
 *
 * Un «recuento» (`tally`) es `array{abandoned:int,total:int,rate:?float}`: `total` son solo los
 * carritos que entran en la tasa y `rate` es `null` sin ninguno.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class HWE_Abandoned_Carts_Metrics {

	public const PERIODS      = array( 7, 30, 90 );
	public const DEFAULT_DAYS = 30;

	/** Semanas de la evolución, incluida la actual. */
	public const WEEKS = 12;

	/** Filas de productos y de orígenes. */
	public const TOP = 10;

	private string $outcome;
	private string $carts;
	private string $items;
	/** Condición de tienda, ya preparada; vacía si se miran todas. */
	private string $only = '';

	/** @param int $weekStart Día en que empieza la semana (0 = domingo), como `start_of_week`. */
	public function __construct(
		private int $days,
		private int $now,
		private int $threshold,
		private \DateTimeZone $zone,
		private int $weekStart = 1,
		private ?int $dataSince = null,
		private ?string $scope = null
	) {
		global $wpdb;
		if ( null !== $scope ) {
			$this->only = (string) $wpdb->prepare( ' AND scope = %s', array( $scope ) );
		}
		$this->outcome = HWE_Abandoned_Carts_Outcome::sql( $now, $threshold );
		$this->carts   = HWE_Abandoned_Carts_Schema::cartsTable();
		$this->items   = HWE_Abandoned_Carts_Schema::itemsTable();
	}

	/** Con los ajustes y la zona horaria del sitio. */
	public static function forSite( int $days, ?string $scope = null ): self {
		$now    = time();
		$since  = HWE_Abandoned_Carts_Schema::recordingSince();
		$months = HWE_Abandoned_Carts_Settings::retentionMonths();
		if ( null !== $since && $months > 0 ) {
			// Lo que la purga ya borró tampoco se puede comparar.
			$since = max( $since, (int) strtotime( "-{$months} months", $now ) );
		}
		return new self(
			in_array( $days, self::PERIODS, true ) ? $days : self::DEFAULT_DAYS,
			$now,
			HWE_Abandoned_Carts_Settings::thresholdSeconds(),
			wp_timezone(),
			(int) get_option( 'start_of_week', 1 ),
			$since,
			$scope
		);
	}

	/**
	 * Tiendas con carritos registrados ('' = la principal). Una sola: no hay nada que separar.
	 *
	 * @return list<string>
	 */
	public static function scopes(): array {
		$table = HWE_Abandoned_Carts_Schema::cartsTable();
		return array_map( 'strval', array_column( self::read( "SELECT DISTINCT scope FROM {$table} ORDER BY scope" ), 'scope' ) );
	}

	/** Tienda que se mira; `null` = todas. */
	public function scope(): ?string {
		return $this->scope;
	}

	public function days(): int {
		return $this->days;
	}

	public function now(): int {
		return $this->now;
	}

	/** Desde cuándo hay datos (inicio del registro o límite de conservación). */
	public function dataSince(): ?int {
		return $this->dataSince;
	}

	/** Medianoche del primer día del periodo; hoy es el último. */
	public function from(): int {
		return $this->midnight( $this->days - 1 );
	}

	/** Último inicio que entra en la tasa: los posteriores son «recientes», compraran o no. */
	private function cutoff(): int {
		return $this->now - $this->threshold;
	}

	/**
	 * Tasa, embudo, valor y lo que queda fuera de la tasa.
	 *
	 * El embudo reparte el total de la tasa: `no_checkout` + `no_order` + `unpaid` + `paid`.
	 *
	 * @return array{
	 *   carts:int, tally:array, previous:?array, value:array<string,float>, recovered:int, emptied:int,
	 *   funnel:array{no_checkout:int,no_order:int,unpaid:int,paid:int},
	 *   outside:array{recent:int,active:int,awaiting_payment:int,login:int,duplicate:int}
	 * } `previous` es `null` si el periodo anterior no está cubierto entero por el registro.
	 */
	public function summary(): array {
		$from     = $this->from();
		$previous = $this->midnight( 2 * $this->days - 1 );
		$rows     = $this->rows(
			"SELECT CASE WHEN created_at >= %s THEN 1 ELSE 0 END AS in_period,
				CASE WHEN created_at > %s THEN 1 ELSE 0 END AS recent, {$this->outcome} AS outcome, excluded, currency,
				COUNT(*) AS carts, SUM(value) AS amount,
				SUM(CASE WHEN emptied_at IS NOT NULL THEN 1 ELSE 0 END) AS emptied,
				SUM(CASE WHEN order_at IS NULL AND checkout_at IS NULL THEN 1 ELSE 0 END) AS no_checkout,
				SUM(CASE WHEN order_at IS NULL AND checkout_at IS NOT NULL THEN 1 ELSE 0 END) AS no_order,
				SUM(CASE WHEN order_at IS NOT NULL THEN 1 ELSE 0 END) AS with_order
			FROM {$this->carts} WHERE created_at >= %s{$this->only}
			GROUP BY in_period, recent, outcome, excluded, currency",
			self::utc( $from ),
			self::utc( $this->cutoff() ),
			self::utc( $previous )
		);

		$count   = array( array(), array() );
		$total   = 0;
		$value   = array();
		$emptied = 0;
		$funnel  = array( 'no_checkout' => 0, 'no_order' => 0, 'unpaid' => 0, 'paid' => 0 );
		$outside = array( 'recent' => 0, 'active' => 0, 'awaiting_payment' => 0, 'login' => 0, 'duplicate' => 0 );
		foreach ( $rows as $row ) {
			$period  = (int) $row['in_period'];
			$outcome = $row['outcome'];
			$carts   = (int) $row['carts'];

			$total  += 1 === $period ? $carts : 0;
			if ( 1 === (int) $row['recent'] ) {
				$outside['recent'] += 1 === $period ? $carts : 0;
				continue;
			}
			$count[ $period ][ $outcome ] = ( $count[ $period ][ $outcome ] ?? 0 ) + $carts;
			if ( 0 === $period ) {
				continue;
			}
			if ( HWE_Abandoned_Carts_Outcome::ABANDONED === $outcome ) {
				$value[ $row['currency'] ] = ( $value[ $row['currency'] ] ?? 0.0 ) + (float) $row['amount'];
				$emptied                  += (int) $row['emptied'];
				$funnel['no_checkout']    += (int) $row['no_checkout'];
				$funnel['no_order']       += (int) $row['no_order'];
				$funnel['unpaid']         += (int) $row['with_order'];
			} elseif ( in_array( $outcome, HWE_Abandoned_Carts_Outcome::RATED, true ) ) {
				$funnel['paid'] += $carts;
			} else {
				$outside[ HWE_Abandoned_Carts_Outcome::EXCLUDED === $outcome ? $row['excluded'] : $outcome ] += $carts;
			}
		}
		arsort( $value );

		return array(
			'carts'     => $total,
			'tally'     => self::tallyOf( $count[1] ),
			'previous'  => $this->covers( $previous ) ? self::tallyOf( $count[0] ) : null,
			'value'     => $value,
			'recovered' => $count[1][ HWE_Abandoned_Carts_Outcome::RECOVERED ] ?? 0,
			'emptied'   => $emptied,
			'funnel'    => $funnel,
			'outside'   => $outside,
		);
	}

	/**
	 * Tasa por semana natural, de la más antigua a la más reciente. No depende del periodo: con 7
	 * días no habría evolución. Se omiten las semanas anteriores al registro.
	 *
	 * @return list<array{from:int,to:int,tally:array,current:bool,provisional:bool,partial:bool}>
	 *         `to` es el inicio de la semana siguiente. `provisional`: aún no entran todos
	 *         sus carritos. `partial`: el registro empezó a mitad de esa semana.
	 */
	public function weeks(): array {
		$today  = $this->localDay( 0 );
		$offset = ( (int) $today->format( 'w' ) - $this->weekStart + 7 ) % 7;
		$bounds = array();
		for ( $i = self::WEEKS - 1; $i >= -1; $i-- ) {
			$bounds[] = $today->modify( sprintf( '%+d days', -$offset - 7 * $i ) )->getTimestamp();
		}

		$cases = '';
		$args  = array();
		for ( $week = 0; $week < self::WEEKS - 1; $week++ ) {
			$cases .= " WHEN created_at < %s THEN {$week}";
			$args[] = self::utc( $bounds[ $week + 1 ] );
		}
		$args[] = self::utc( $bounds[0] );
		$args[] = self::utc( $this->cutoff() );
		$rows   = $this->rows(
			"SELECT CASE{$cases} ELSE " . ( self::WEEKS - 1 ) . " END AS week_index, {$this->outcome} AS outcome, COUNT(*) AS carts
			FROM {$this->carts} WHERE created_at >= %s AND created_at <= %s{$this->only} GROUP BY week_index, outcome",
			...$args
		);

		$count = array_fill( 0, self::WEEKS, array() );
		foreach ( $rows as $row ) {
			$count[ (int) $row['week_index'] ][ $row['outcome'] ] = (int) $row['carts'];
		}

		$weeks = array();
		foreach ( $count as $week => $outcomes ) {
			[ $from, $to ] = array( $bounds[ $week ], $bounds[ $week + 1 ] );
			if ( null === $this->dataSince || $to <= $this->dataSince ) {
				continue;
			}
			$weeks[] = array(
				'from'        => $from,
				'to'          => $to,
				'tally'       => self::tallyOf( $outcomes ),
				'current'     => $to > $this->now,
				'provisional' => $to + $this->threshold > $this->now,
				'partial'     => ! $this->covers( $from ),
			);
		}
		return $weeks;
	}

	/**
	 * Productos presentes en más carritos abandonados. Las variaciones suman en su producto.
	 * No necesita el corte: un carrito abandonado siempre empezó hace al menos el umbral.
	 *
	 * @return list<array{id:int,name:string,carts:int,units:int,value:array<string,float>}>
	 *         `name` vacío: el producto ya no existe.
	 */
	public function products(): array {
		global $wpdb;
		$source = "FROM {$this->items} i INNER JOIN {$this->carts} c ON c.id = i.cart_id
			WHERE c.created_at >= %s AND {$this->outcome} = 'abandoned'{$this->only}";
		$from   = self::utc( $this->from() );

		$products = array();
		foreach (
			$this->rows(
				"SELECT i.product_id, COUNT(DISTINCT i.cart_id) AS carts, SUM(i.quantity) AS units {$source}
				GROUP BY i.product_id ORDER BY carts DESC, units DESC, i.product_id ASC LIMIT %d",
				$from,
				self::TOP
			) as $row
		) {
			$id              = (int) $row['product_id'];
			$products[ $id ] = array(
				'id'    => $id,
				'name'  => '',
				'carts' => (int) $row['carts'],
				'units' => (int) $row['units'],
				'value' => array(),
			);
		}
		if ( array() === $products ) {
			return array();
		}

		$ids   = array_keys( $products );
		$marks = implode( ',', array_fill( 0, count( $ids ), '%d' ) );
		foreach (
			$this->rows(
				"SELECT i.product_id, c.currency, SUM(i.total) AS amount {$source} AND i.product_id IN ({$marks})
				GROUP BY i.product_id, c.currency ORDER BY amount DESC",
				$from,
				...$ids
			) as $row
		) {
			$products[ (int) $row['product_id'] ]['value'][ $row['currency'] ] = (float) $row['amount'];
		}
		foreach ( $this->rows( "SELECT ID, post_title FROM {$wpdb->posts} WHERE ID IN ({$marks})", ...$ids ) as $row ) {
			$products[ (int) $row['ID'] ]['name'] = trim( (string) $row['post_title'] );
		}
		return array_values( $products );
	}

	/**
	 * Tasa por dispositivo, tipo de cliente y cupón. Sin valor conocido, la clave es `''`.
	 *
	 * @return array{device:array<string,array>,customer:array<string,array>,coupon:array<string,array>}
	 */
	public function segments(): array {
		$columns = array( 'device' => 'device', 'customer' => 'is_customer', 'coupon' => 'has_coupon' );
		$count   = array( 'device' => array(), 'customer' => array(), 'coupon' => array() );
		foreach (
			$this->rows(
				"SELECT device, is_customer, has_coupon, {$this->outcome} AS outcome, COUNT(*) AS carts
				FROM {$this->carts} WHERE created_at >= %s AND created_at <= %s{$this->only} GROUP BY device, is_customer, has_coupon, outcome",
				self::utc( $this->from() ),
				self::utc( $this->cutoff() )
			) as $row
		) {
			foreach ( $columns as $segment => $column ) {
				$key = (string) $row[ $column ];
				$count[ $segment ][ $key ][ $row['outcome'] ] = ( $count[ $segment ][ $key ][ $row['outcome'] ] ?? 0 ) + (int) $row['carts'];
			}
		}
		return array_map(
			static fn ( array $values ): array => array_filter(
				array_map( array( self::class, 'tallyOf' ), $values ),
				static fn ( array $tally ): bool => $tally['total'] > 0
			),
			$count
		);
	}

	/**
	 * Tasa por origen, de los que más carritos traen.
	 *
	 * @return array{covered:int,rows:list<array{type:string,source:string,medium:string,tally:array}>}
	 *         `covered`: carritos de la tasa con origen conocido, estén o no en las filas.
	 */
	public function sources(): array {
		$known = "FROM {$this->carts} WHERE created_at >= %s AND created_at <= %s AND (source_type IS NOT NULL OR source IS NOT NULL)
			AND {$this->outcome} IN ('" . implode( "','", HWE_Abandoned_Carts_Outcome::RATED ) . "'){$this->only}";
		$range = array( self::utc( $this->from() ), self::utc( $this->cutoff() ) );
		return array(
			'covered' => (int) $this->rows( "SELECT COUNT(*) AS carts {$known}", ...$range )[0]['carts'],
			'rows'    => array_map(
				static fn ( array $row ): array => array(
					'type'   => (string) $row['source_type'],
					'source' => (string) $row['source'],
					'medium' => (string) $row['medium'],
					'tally'  => self::tally( (int) $row['abandoned'], (int) $row['total'] ),
				),
				$this->rows(
					"SELECT source_type, source, medium, COUNT(*) AS total,
						SUM(CASE WHEN {$this->outcome} = 'abandoned' THEN 1 ELSE 0 END) AS abandoned {$known}
					GROUP BY source_type, source, medium ORDER BY total DESC, source_type ASC, source ASC, medium ASC LIMIT %d",
					...array( ...$range, self::TOP )
				)
			),
		);
	}

	/**
	 * Tiempo desde que se abre el carrito hasta que se crea el pedido, de los que compraron.
	 *
	 * @return array{total:int,median:?int,under_hour:int,under_day:int,over_day:int} Mediana en segundos.
	 */
	public function orderTimes(): array {
		$elapsed = 'TIMESTAMPDIFF(SECOND, created_at, order_at)';
		$bought  = "FROM {$this->carts} WHERE created_at >= %s AND created_at <= %s AND order_at IS NOT NULL AND {$this->outcome} IN ('purchased','recovered'){$this->only}";
		$range   = array( self::utc( $this->from() ), self::utc( $this->cutoff() ) );
		$row     = $this->rows(
			"SELECT COUNT(*) AS total,
				COALESCE(SUM(CASE WHEN {$elapsed} < 3600 THEN 1 ELSE 0 END), 0) AS under_hour,
				COALESCE(SUM(CASE WHEN {$elapsed} > 86400 THEN 1 ELSE 0 END), 0) AS over_day {$bought}",
			...$range
		)[0];
		$total  = (int) $row['total'];
		$median = null;
		if ( $total > 0 ) {
			// La del medio, o la media de las dos del medio si son pares.
			$middle = array_column(
				$this->rows( "SELECT {$elapsed} AS elapsed {$bought} ORDER BY elapsed LIMIT %d OFFSET %d", ...array( ...$range, 2 - $total % 2, intdiv( $total - 1, 2 ) ) ),
				'elapsed'
			);
			$median = (int) round( array_sum( $middle ) / count( $middle ) );
		}
		return array(
			'total'      => $total,
			'median'     => $median,
			'under_hour' => (int) $row['under_hour'],
			'under_day'  => $total - (int) $row['under_hour'] - (int) $row['over_day'],
			'over_day'   => (int) $row['over_day'],
		);
	}

	// ------------------------------------------------------------------------
	//  Piezas
	// ------------------------------------------------------------------------

	/** @return array{abandoned:int,total:int,rate:?float} */
	public static function tally( int $abandoned, int $total ): array {
		return array(
			'abandoned' => $abandoned,
			'total'     => $total,
			'rate'      => $total > 0 ? 100 * $abandoned / $total : null,
		);
	}

	/** @param array<string,int> $outcomes Carritos por resultado. */
	private static function tallyOf( array $outcomes ): array {
		return self::tally(
			$outcomes[ HWE_Abandoned_Carts_Outcome::ABANDONED ] ?? 0,
			array_sum( array_intersect_key( $outcomes, array_flip( HWE_Abandoned_Carts_Outcome::RATED ) ) )
		);
	}

	/** ¿El registro cubre desde ese momento? */
	private function covers( int $moment ): bool {
		return null !== $this->dataSince && $this->dataSince <= $moment;
	}

	private function midnight( int $daysAgo ): int {
		return $this->localDay( $daysAgo )->getTimestamp();
	}

	/** Medianoche local de hace N días: por calendario, así un cambio de hora no la mueve. */
	private function localDay( int $daysAgo ): \DateTimeImmutable {
		return ( new \DateTimeImmutable( '@' . $this->now ) )->setTimezone( $this->zone )->modify( "-{$daysAgo} days" )->setTime( 0, 0 );
	}

	private static function utc( int $timestamp ): string {
		return gmdate( 'Y-m-d H:i:s', $timestamp );
	}

	/**
	 * El resultado y la tienda ya van preparados dentro del SQL: volver a pasarlos por `prepare()`
	 * es inocuo porque no contienen ningún `%`.
	 *
	 * @return list<array<string,mixed>>
	 */
	private function rows( string $sql, mixed ...$args ): array {
		global $wpdb;
		return self::read( (string) $wpdb->prepare( $sql, $args ) ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
	}

	/** @return list<array<string,mixed>> */
	private static function read( string $sql ): array {
		global $wpdb;
		$rows = $wpdb->get_results( $sql, 'ARRAY_A' ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
		// Una lectura fallida devuelve vacío: sin esto, el panel diría «0 carritos» con la base caída.
		if ( '' !== (string) $wpdb->last_error ) {
			throw new \RuntimeException( 'fallo de base de datos: ' . $wpdb->last_error );
		}
		return (array) $rows;
	}
}
