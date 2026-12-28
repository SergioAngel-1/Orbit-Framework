<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE_Abandoned_Carts_Metrics as Metrics;
use HWE_Abandoned_Carts_Panel as Panel;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/** La pantalla con respuestas de base de datos preparadas: qué enseña y cómo lo explica. */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class PanelTest extends TestCase
{
    private const NOW = 1_800_000_000; // Viernes 15 de enero de 2027, 08:00 UTC.
    private const DAY = 86400;

    /** @var array<string,list<array<string,mixed>>> Respuesta por fragmento del SQL. */
    private array $answers = [];
    /** @var list<string> */
    private array $queries = [];
    private bool $down = false;
    private bool $allowed = true;
    private ?int $since = 1;
    private string $zone = 'UTC';
    /** @var list<string> */
    private array $logged = [];

    protected function setUp(): void
    {
        parent::setUp();
        $answer = function (string $sql): ?array {
            $this->queries[] = $sql;
            if ($this->down) {
                return null;
            }
            foreach ($this->answers as $fragment => $rows) {
                if (str_contains($sql, $fragment)) {
                    return $rows;
                }
            }
            return str_contains($sql, 'under_hour') ? [['total' => 0, 'under_hour' => 0, 'over_day' => 0]]
                : (str_contains($sql, 'SELECT COUNT(*) AS carts') ? [['carts' => 0]] : []);
        };
        $GLOBALS['wpdb'] = new class ($answer) {
            public string $prefix = 'wp_';
            public string $posts = 'wp_posts';
            public string $last_error = '';

            public function __construct(private \Closure $answer)
            {
            }

            public function prepare(string $sql, array $args): string
            {
                return vsprintf(str_replace('%s', "'%s'", $sql), $args);
            }

            public function get_results(string $sql, string $output): array
            {
                $rows = ($this->answer)($sql);
                $this->last_error = null === $rows ? 'server has gone away' : '';
                return $rows ?? [];
            }
        };

        Functions\when('time')->justReturn(self::NOW);
        Functions\when('error_log')->alias(function (string $m): bool {
            $this->logged[] = $m;
            return true;
        });
        Functions\when('current_user_can')->alias(fn (string $cap): bool => 'manage_woocommerce' === $cap && $this->allowed);
        Functions\when('get_option')->alias(fn (string $name, mixed $default = false): mixed => match ($name) {
            'hwe_abandoned_carts_since' => $this->since ?? $default,
            'date_format' => 'd/m/Y',
            'start_of_week' => '1',
            default => $default,
        });
        Functions\when('wp_timezone')->alias(fn (): \DateTimeZone => new \DateTimeZone($this->zone));
        Functions\when('wp_date')->alias(
            fn (string $format, int $at): string => (new \DateTimeImmutable("@$at"))->setTimezone(new \DateTimeZone($this->zone))->format($format)
        );
        Functions\when('number_format_i18n')->alias(static fn (float $n, int $d = 0): string => number_format($n, $d, ',', '.'));
        Functions\when('absint')->alias(static fn (mixed $n): int => abs((int) $n));
        Functions\when('wp_unslash')->returnArg();
        Functions\when('sanitize_text_field')->returnArg();
        Functions\when('wp_kses_post')->returnArg();
        Functions\when('wc_price')->alias(static fn (float $v, array $a): string => "<bdi>{$a['currency']} " . number_format($v, 0, ',', '.') . '</bdi>');
        Functions\when('admin_url')->alias(static fn (string $path = ''): string => 'https://t.test/wp-admin/' . $path);
        Functions\when('add_query_arg')->alias(static fn (array $args, string $url): string => $url . '?' . http_build_query($args));
        Functions\stubEscapeFunctions();

        $this->loadOwnFile('plugins/hwe-abandoned-carts/hwe-abandoned-carts.php');
    }

    public function testTheScreenHangsFromWooCommerceForWhoManagesIt(): void
    {
        Functions\expect('add_submenu_page')->once()->with(
            'woocommerce', 'Carritos abandonados', 'Carritos abandonados', 'manage_woocommerce', 'hwe-abandoned-carts', [Panel::class, 'render']
        );
        Panel::addMenu();

        $this->allowed = false;
        $this->assertSame('', $this->page());
        $this->assertSame([], $this->queries);
    }

    public function testTheRateItsBaseAndTheComparison(): void
    {
        $this->summary();
        $text = $this->text();

        $this->assertStringContainsString("62,5\u{a0}% 25 de 40 carritos no acabaron en compra.", $text);
        $this->assertStringContainsString("12,5 puntos más que en los 30 días anteriores (50,0\u{a0}%, 5 de 10).", $text);
        $this->assertStringContainsString("8 de 25 (32,0\u{a0}%)", $text, 'Los vaciados, sobre los abandonados.');
        $this->assertStringContainsString("3 de 40 (7,5\u{a0}%)", $text, 'Los recuperados, sobre la tasa.');
    }

    public function testTheFunnelEndsInTheSameFigureAsTheRate(): void
    {
        $this->summary();
        $text = $this->text();
        $this->assertStringContainsString("Con productos 40 10 de 40 (25,0\u{a0}%) no abrieron el checkout", $text);
        $this->assertStringContainsString("Abrieron el checkout 30 9 de 30 (30,0\u{a0}%) no crearon el pedido", $text);
        $this->assertStringContainsString("Crearon el pedido 21 6 de 21 (28,6\u{a0}%) no lo pagaron", $text);
        $this->assertStringContainsString('Pagaron 15 —', $text);
    }

    public function testWhatIsOutsideTheRateIsListedSeparately(): void
    {
        $this->summary();
        $text = $this->text();
        $this->assertMatchesRegularExpression('/Recientes Empezados hace menos de 24 h, hayan comprado o no. 9 Activos [^0-9]+ 4 En espera de pago [^0-9]+ 2 Descartados al iniciar sesión [^0-9]+ 7 Duplicados [^0-9]+ 1\b/u', $text);
    }

    public function testValuesAreShownPerCurrency(): void
    {
        $this->summary();
        $html = $this->page();
        $this->assertStringContainsString('<bdi>COP 900.000</bdi> COP<br><bdi>USD 120</bdi> USD', $html);
    }

    #[DataProvider('comparisons')]
    public function testTheComparisonIsOnlyMadeWhenItMeansSomething(?int $since, array $previous, string $expected): void
    {
        $this->since = $since;
        $this->answers = ['in_period' => [$this->group(1, 'abandoned', 1), $this->group(1, 'purchased', 1), ...$previous]];
        $this->assertStringContainsString($expected, $this->text());
    }

    /** @return iterable<string,array{0:?int,1:array,2:string}> */
    public static function comparisons(): iterable
    {
        $row = static fn (string $outcome): array => self::group(0, $outcome, 1);
        yield 'el registro empezó dentro del periodo anterior' => [self::NOW - 40 * self::DAY, [$row('purchased')], 'solo hay datos desde el 06/12/2026.'];
        yield 'sin fecha de inicio' => [null, [], 'el registro no los cubre.'];
        yield 'nadie terminó antes' => [1, [$row('active')], 'ningún carrito entra en la tasa.'];
        yield 'igual' => [1, [$row('abandoned'), $row('purchased')], 'Igual que en los 30 días anteriores'];
        yield 'menos' => [1, [$row('abandoned')], '50,0 puntos menos que'];
    }

    public function testWithoutCartsItSaysSinceWhenThereAreData(): void
    {
        $this->since = self::NOW - 3 * self::DAY;
        $text = $this->text();
        $this->assertStringContainsString('No hay carritos en este periodo. Hay datos desde el 12/01/2027', $text);
        $this->assertStringNotContainsString('En qué paso se pierden', $text);
    }

    public function testWithOnlyActiveCartsThereIsNoRateYet(): void
    {
        $this->answers = ['in_period' => [$this->group(1, 'active', 3)]];
        $text = $this->text();
        $this->assertStringContainsString('Aún no hay tasa', $text);
        $this->assertStringContainsString('Activos', $text);
        $this->assertStringNotContainsString('NAN', strtoupper($text));
    }

    /** Sin el corte, los últimos días contarían compras sin sus abandonos. */
    public function testEveryRateReadsOnlyCartsOlderThanTheThreshold(): void
    {
        $this->page();
        $cut = "created_at <= '2027-01-14 08:00:00'";
        foreach (['week_index', 'GROUP BY device', 'SELECT COUNT(*) AS carts', 'under_hour'] as $query) {
            $sql = array_values(array_filter($this->queries, static fn (string $q): bool => str_contains($q, $query)));
            $this->assertStringContainsString($cut, $sql[0] ?? '', $query);
        }
        $this->assertStringContainsString("created_at > '2027-01-14 08:00:00' THEN 1 ELSE 0 END AS recent", implode("\n", $this->queries));
    }

    public function testBlocksFollowTheReadingOrder(): void
    {
        $this->summary();
        $this->answers += [
            'COUNT(DISTINCT i.cart_id)' => [['product_id' => 5, 'carts' => 9, 'units' => 12]],
            'GROUP BY source_type' => [['source_type' => 'utm', 'source' => 'a', 'medium' => 'b', 'total' => 1, 'abandoned' => 1]],
            'under_hour' => [['total' => 1, 'under_hour' => 1, 'over_day' => 0]],
            'AS elapsed' => [['elapsed' => 60]],
        ];
        $html = $this->page();
        preg_match_all('#<section><h2>(.*?)</h2>#', $html, $titles);
        $this->assertSame([
            'Tasa de abandono', 'En qué paso se pierden', 'Evolución por semanas', 'Productos más abandonados',
            'Quién abandona más', 'De dónde venían', 'Cuánto tardan en hacer el pedido', 'Carritos que no entran en la tasa',
        ], $titles[1]);
        $this->assertSame(8, substr_count($html, '</section>'));
        $this->assertSame(substr_count($html, '<div'), substr_count($html, '</div>'));
    }

    public function testADatabaseFailureIsNotShownAsZero(): void
    {
        $this->down = true;
        $text = $this->text();
        $this->assertStringContainsString('No se pudieron leer las cifras.', $text);
        $this->assertStringNotContainsString('No hay carritos', $text);
        $this->assertCount(1, $this->logged);
    }

    // ── Semanas ───────────────────────────────────────────────────────────

    public function testTheCurrentWeekIsMarkedAsIncomplete(): void
    {
        $this->answers = ['week_index' => [
            ['week_index' => 11, 'outcome' => 'purchased', 'carts' => 2],
            ['week_index' => 10, 'outcome' => 'abandoned', 'carts' => 1],
            ['week_index' => 10, 'outcome' => 'purchased', 'carts' => 3],
        ]];
        $text = $this->text();
        $this->assertStringContainsString("11 Jan – 17 Jan En curso: incompleta. 0 de 2 (0,0\u{a0}%)", $text);
        $this->assertStringContainsString("4 Jan – 10 Jan 1 de 4 (25,0\u{a0}%)", $text);
        $this->assertStringContainsString('28 Dec – 3 Jan Ningún carrito en la tasa', $text);
    }

    public function testAFinishedWeekIsProvisionalWhileItsCartsCanBeActive(): void
    {
        // Lunes a las 08:00: los carritos del domingo por la tarde todavía no llevan 24 h.
        $weeks = $this->metrics(self::NOW + 3 * self::DAY)->weeks();
        [$last, $current] = array_slice($weeks, -2);
        $this->assertSame([true, true], [$current['current'], $current['provisional']]);
        $this->assertSame([false, true], [$last['current'], $last['provisional']]);
        $this->assertSame([false, false], [$weeks[0]['current'], $weeks[0]['provisional']]);
    }

    public function testWeeksBeforeTheRecordAreOmitted(): void
    {
        $weeks = $this->metrics(self::NOW, 'UTC', gmmktime(12, 0, 0, 1, 6, 2027))->weeks();
        $this->assertCount(2, $weeks);
        $this->assertSame([true, false], array_column($weeks, 'partial'));
    }

    public function testADaylightSavingChangeDoesNotMoveTheCut(): void
    {
        // Madrid pasó a horario de verano el domingo 28 de marzo de 2027.
        $metrics = $this->metrics(gmmktime(10, 0, 0, 4, 2, 2027), 'Europe/Madrid');
        [$before, $current] = array_slice($metrics->weeks(), -2);
        $this->assertSame(gmmktime(23, 0, 0, 3, 21, 2027), $before['from']);
        $this->assertSame(gmmktime(22, 0, 0, 3, 28, 2027), $current['from']);
        $this->assertSame(gmmktime(23, 0, 0, 3, 3, 2027), $metrics->from());
    }

    // ── Productos, grupos, origen y tiempos ───────────────────────────────

    public function testProductsAreNamedInOneQueryAndADeletedOneKeepsItsId(): void
    {
        $this->answers = [
            'COUNT(DISTINCT i.cart_id)' => [
                ['product_id' => 5, 'carts' => 9, 'units' => 12],
                ['product_id' => 6, 'carts' => 4, 'units' => 4],
            ],
            'SUM(i.total)' => [['product_id' => 5, 'currency' => 'COP', 'amount' => '45000.0000']],
            'post_title' => [['ID' => 5, 'post_title' => 'Crema <script>alert(1)</script>']],
        ];
        $html = $this->page();
        $this->assertStringContainsString('Crema &lt;script&gt;', $html);
        $this->assertStringNotContainsString('<script>', $html);
        $this->assertStringContainsString('post.php?post=5', $html);
        $this->assertStringContainsString('<th scope="row">Producto #6</th>', $html);
        $this->assertCount(1, preg_grep('/post_title/', $this->queries));
    }

    public function testGroupsShowTheirBaseAndHideEmptyOnes(): void
    {
        $this->summary();
        $this->answers['GROUP BY device'] = [
            ['device' => 'mobile', 'is_customer' => 0, 'has_coupon' => 0, 'outcome' => 'abandoned', 'carts' => 3],
            ['device' => 'mobile', 'is_customer' => 1, 'has_coupon' => 0, 'outcome' => 'purchased', 'carts' => 1],
            ['device' => null, 'is_customer' => 1, 'has_coupon' => 0, 'outcome' => 'recovered', 'carts' => 1],
            ['device' => 'desktop', 'is_customer' => 0, 'has_coupon' => 1, 'outcome' => 'active', 'carts' => 5],
        ];
        $text = $this->text();
        $this->assertStringContainsString("Dispositivo Móvil 3 de 4 (75,0\u{a0}%) Sin dato 0 de 1 (0,0\u{a0}%)", $text);
        $this->assertStringContainsString("Cliente Invitado 3 de 3 (100,0\u{a0}%) Con cuenta 0 de 2 (0,0\u{a0}%)", $text);
        $this->assertStringNotContainsString('Ordenador', $text);
        $this->assertStringNotContainsString('Con cupón', $text);
    }

    public function testTheSourceSaysWhomItCoversAndHidesWithoutData(): void
    {
        $this->summary();
        $this->assertStringNotContainsString('De dónde venían', $this->text());

        $this->answers['SELECT COUNT(*) AS carts'] = [['carts' => 12]];
        $this->answers['GROUP BY source_type'] = [
            ['source_type' => 'utm', 'source' => 'google', 'medium' => 'cpc', 'total' => 8, 'abandoned' => 6],
            ['source_type' => 'typein', 'source' => '(direct)', 'medium' => null, 'total' => 4, 'abandoned' => 1],
        ];
        $text = $this->text();
        $this->assertStringContainsString("Solo cubre a quien aceptó las cookies: 12 de 40 (30,0\u{a0}%) de los carritos", $text);
        $this->assertStringContainsString("google / cpc Campaña 6 de 8 (75,0\u{a0}%)", $text);
        $this->assertStringContainsString("Entrada directa 1 de 4 (25,0\u{a0}%)", $text);
    }

    public function testTheInstanceNamesItsOwnSourceTypes(): void
    {
        Filters\expectApplied('hwe_abandoned_carts_source_types')->andReturnUsing(
            static fn (array $types): array => ['afiliado' => 'Afiliados'] + $types
        );
        $this->summary();
        $this->answers['SELECT COUNT(*) AS carts'] = [['carts' => 12]];
        $this->answers['GROUP BY source_type'] = [
            ['source_type' => 'afiliado', 'source' => 'blog', 'medium' => null, 'total' => 8, 'abandoned' => 6],
            ['source_type' => 'otro', 'source' => 'x', 'medium' => null, 'total' => 1, 'abandoned' => 1],
        ];
        $text = $this->text();
        $this->assertStringContainsString('blog Afiliados 6 de 8', $text);
        $this->assertStringContainsString('x otro 1 de 1', $text, 'Un tipo sin nombre se enseña tal cual.');
    }

    // ── Tiendas por host ──────────────────────────────────────────────────

    public function testWithASingleStoreThereIsNoSelector(): void
    {
        $this->summary();
        $this->answers['DISTINCT scope'] = [['scope' => '']];
        $html = $this->page();
        $this->assertStringNotContainsString('aria-label="Tienda"', $html);
        $this->assertStringNotContainsString('scope =', implode("\n", $this->queries));
    }

    #[DataProvider('stores')]
    public function testAStoreCanBeSeenOnItsOwn(?string $asked, string $current, ?string $condition): void
    {
        $this->summary();
        $this->answers['DISTINCT scope'] = [['scope' => ''], ['scope' => 'norte']];
        $_GET['period'] = '7';
        if (null !== $asked) {
            $_GET['scope'] = $asked;
        }
        $html = $this->page();
        $this->assertStringContainsString('aria-label="Tienda"', $html);
        $this->assertStringContainsString('aria-current="page">' . $current . '</a>', $html);
        $this->assertSame(2, substr_count($html, 'aria-current'));
        $this->assertStringContainsString('period=7&scope=norte"', html_entity_decode($html), 'Cambiar de tienda conserva el periodo.');

        foreach (array_filter($this->queries, static fn (string $q): bool => str_contains($q, 'created_at')) as $sql) {
            null === $condition
                ? $this->assertStringNotContainsString('scope =', $sql)
                : $this->assertStringContainsString($condition, $sql);
        }
    }

    /** @return iterable<string,array{0:?string,1:string,2:?string}> */
    public static function stores(): iterable
    {
        yield 'todas' => [null, 'Todas las tiendas', null];
        yield 'la principal' => ['', 'Tienda principal', "scope = ''"];
        yield 'una tienda' => ['norte', 'norte', "scope = 'norte'"];
        yield 'inventada' => ["x' OR 1=1", 'Todas las tiendas', null];
    }

    #[DataProvider('durations')]
    public function testTheMedianIsReadable(array $middle, string $expected): void
    {
        $this->answers = [
            'under_hour' => [['total' => 10, 'under_hour' => 6, 'over_day' => 1]],
            'AS elapsed' => array_map(static fn (int $s): array => ['elapsed' => $s], $middle),
        ];
        $text = $this->text();
        $this->assertStringContainsString("tardó $expected o menos", $text);
        $this->assertStringContainsString("De 1 a 24 horas 3 de 10 (30,0\u{a0}%)", $text);
    }

    /** @return iterable<string,array{0:list<int>,1:string}> */
    public static function durations(): iterable
    {
        yield 'segundos' => [[20, 40], 'menos de 1 min'];
        yield 'minutos' => [[600, 1200], '15 min'];
        yield 'horas' => [[7200, 8400], '2 h 10 min'];
        yield 'días' => [[self::DAY, self::DAY + 7200], '1 día 1 h'];
    }

    // ── Accesibilidad y periodo ───────────────────────────────────────────

    public function testEveryBarRepeatsAWrittenFigureAndIsHiddenFromReaders(): void
    {
        $this->summary();
        $html = $this->page();
        $this->assertGreaterThan(3, substr_count($html, 'class="hwe-ac-bar"'));
        $this->assertSame(substr_count($html, 'class="hwe-ac-bar"'), substr_count($html, 'class="hwe-ac-bar" aria-hidden="true"'));
        $this->assertStringContainsString('width:75.0%', $this->barsOf('Abrieron el checkout'), 'Punto decimal, también en español.');
        $this->assertSame(substr_count($html, '<table'), substr_count($html, 'aria-label="') - 1, 'Cada tabla tiene nombre; el otro es el del periodo.');
    }

    #[DataProvider('periods')]
    public function testOnlyTheOfferedPeriodsAreAccepted(string $asked, string $current): void
    {
        $_GET['period'] = $asked;
        $html = $this->page();
        $this->assertStringContainsString('period=' . $current . '" class="current" aria-current="page"', $html);
        $this->assertSame(1, substr_count($html, 'aria-current'));
    }

    /** @return iterable<string,array{0:string,1:string}> */
    public static function periods(): iterable
    {
        yield 'ofrecido' => ['90', '90'];
        yield 'inventado' => ['3650', '30'];
        yield 'texto' => ['x', '30'];
    }

    // ── Ayudas ────────────────────────────────────────────────────────────

    /** 40 carritos en la tasa (25 abandonados, 12 comprados, 3 recuperados) y 14 fuera. */
    private function summary(): void
    {
        $this->answers = ['in_period' => [
            self::group(1, 'abandoned', 20, ['amount' => '900000', 'emptied' => 8, 'no_checkout' => 10, 'no_order' => 6, 'with_order' => 4]),
            self::group(1, 'abandoned', 5, ['currency' => 'USD', 'amount' => '120', 'no_order' => 3, 'with_order' => 2]),
            self::group(1, 'purchased', 12, ['with_order' => 12]),
            self::group(1, 'recovered', 3, ['with_order' => 3]),
            self::group(1, 'purchased', 6, ['recent' => 1, 'with_order' => 6]),
            self::group(1, 'active', 2, ['recent' => 1]),
            self::group(1, 'excluded', 1, ['recent' => 1, 'excluded' => 'login']),
            self::group(0, 'purchased', 50, ['recent' => 1]),
            self::group(1, 'active', 4),
            self::group(1, 'awaiting_payment', 2),
            self::group(1, 'excluded', 7, ['excluded' => 'login']),
            self::group(1, 'excluded', 1, ['excluded' => 'duplicate']),
            self::group(0, 'abandoned', 5),
            self::group(0, 'purchased', 5),
        ]];
    }

    private static function group(int $period, string $outcome, int $carts, array $more = []): array
    {
        return $more + [
            'in_period' => $period, 'recent' => 0, 'outcome' => $outcome, 'excluded' => null, 'currency' => 'COP', 'carts' => $carts,
            'amount' => '0', 'emptied' => 0, 'no_checkout' => 0, 'no_order' => 0, 'with_order' => 0,
        ];
    }

    private function metrics(int $now, string $zone = 'UTC', int $since = 1): Metrics
    {
        return new Metrics(30, $now, self::DAY, new \DateTimeZone($zone), 1, $since);
    }

    private function page(): string
    {
        ob_start();
        Panel::render();
        return (string) ob_get_clean();
    }

    private function text(): string
    {
        $html = preg_replace('#<style>.*?</style>#s', '', $this->page());
        return trim(preg_replace('/ +/', ' ', html_entity_decode(strip_tags(str_replace('<', ' <', $html)))));
    }

    private function barsOf(string $row): string
    {
        return preg_match('#' . preg_quote($row, '#') . '</th>.*?</tr>#s', $this->page(), $m) ? $m[0] : '';
    }
}
