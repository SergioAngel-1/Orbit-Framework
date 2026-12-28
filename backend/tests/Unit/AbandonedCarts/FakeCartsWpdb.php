<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

/**
 * `$wpdb` en memoria para el módulo `abandoned-carts`: guarda las dos tablas e interpreta solo las
 * sentencias que emite `Store`. Una sentencia desconocida lanza, para que un cambio en el SQL no
 * pase inadvertido. Impone el índice único de `open_key`, que es la garantía que se prueba.
 */
final class FakeCartsWpdb
{
    public string $prefix = 'wp_';
    public string $last_error = '';
    /** @var array<int,array<string,mixed>> */
    public array $carts = [];
    /** @var list<array<string,mixed>> */
    public array $items = [];
    /** @var list<string> Sentencias que escriben. */
    public array $writes = [];
    /** Toda sentencia falla, como con la base de datos caída. */
    public bool $down = false;
    /** `false` = dbDelta no pudo crear las tablas (p. ej. sin permiso CREATE). */
    public bool $tablesExist = true;
    /** @var list<bool> */
    public array $suppressed = [];
    /** Se ejecuta una vez, justo antes de insertar un carrito: la «otra petición». */
    public ?\Closure $beforeInsert = null;

    private int $nextId = 1;
    private bool $suppress = false;
    /** @var array{0:array,1:array}|null */
    private ?array $snapshot = null;

    public function suppress_errors(bool $suppress = true): bool
    {
        $previous = $this->suppress;
        $this->suppress = $suppress;
        $this->suppressed[] = $suppress;
        return $previous;
    }

    public function get_charset_collate(): string
    {
        return '';
    }

    public function prepare(string $sql, array $args): string
    {
        return preg_replace_callback('/%[ds]/', static function (array $m) use (&$args): string {
            $value = array_shift($args);
            return '%d' === $m[0] ? (string) (int) $value : "'" . addslashes((string) $value) . "'";
        }, $sql);
    }

    public function esc_like(string $text): string
    {
        return addcslashes($text, '_%\\');
    }

    public function get_var(string $sql): ?string
    {
        if (!preg_match("/^SHOW TABLES LIKE '(.+)'$/", $sql, $m)) {
            throw new \LogicException('Lectura no prevista en el doble: ' . $sql);
        }
        return $this->tablesExist ? stripslashes(stripslashes($m[1])) : null;
    }

    /** Crea un carrito directamente (estado previo de un test). */
    public function seed(array $row): int
    {
        $id = $this->nextId++;
        $this->carts[$id] = array_merge([
            'id' => $id, 'cart_key' => "k$id", 'open_key' => null, 'created_at' => '2027-01-01 00:00:00',
            'last_activity_at' => '2027-01-01 00:00:00', 'max_gap' => 0, 'checkout_at' => null, 'order_at' => null,
            'order_id' => null, 'order_status' => null, 'purchased_at' => null, 'emptied_at' => null,
            'excluded' => null, 'is_customer' => 0, 'device' => null, 'source_type' => null, 'source' => null,
            'medium' => null, 'campaign' => null, 'has_coupon' => 0, 'items_count' => 0, 'value' => '0.0000',
            'currency' => '', 'scope' => '',
        ], $row);
        return $id;
    }

    public function update(string $table, array $data, array $where): int|false
    {
        if ($this->fails()) {
            return false;
        }
        $this->writes[] = 'UPDATE ' . $table;
        return $this->change(
            static fn (array $row): bool => $where == array_intersect_key($row, $where),
            $data
        );
    }

    public function query(string $sql): int|false
    {
        if ($this->fails()) {
            return false;
        }
        switch ($sql) {
            case 'START TRANSACTION':
                $this->snapshot = [$this->carts, $this->items];
                return 0;
            case 'COMMIT':
                $this->snapshot = null;
                return 0;
            case 'ROLLBACK':
                [$this->carts, $this->items] = $this->snapshot ?? [$this->carts, $this->items];
                return 0;
        }

        $this->writes[] = $sql;
        if (preg_match("/^INSERT INTO wp_hwe_carts .*VALUES \('(.+?)', '(.+?)', '(.*?)', '(.+?)', '(.+?)'\) ON DUPLICATE KEY/", $sql, $m)) {
            if (null !== $this->beforeInsert) {
                $other = $this->beforeInsert;
                $this->beforeInsert = null;
                $other();
            }
            if (in_array($m[2], array_column($this->carts, 'open_key'), true)) {
                return 0;
            }
            $this->seed(['cart_key' => $m[1], 'open_key' => $m[2], 'scope' => $m[3], 'created_at' => $m[4], 'last_activity_at' => $m[5]]);
            return 1;
        }
        if (preg_match('/^INSERT INTO wp_hwe_cart_items .*? VALUES (.+)$/', $sql, $m)) {
            preg_match_all("/\((\d+), (\d+), (\d+), (\d+), '([\d.-]+)'\)/", $m[1], $rows, PREG_SET_ORDER);
            foreach ($rows as $r) {
                $this->items[] = [
                    'cart_id' => (int) $r[1], 'product_id' => (int) $r[2], 'variation_id' => (int) $r[3],
                    'quantity' => (int) $r[4], 'total' => $r[5],
                ];
            }
            return count($rows);
        }
        if (preg_match('/^DELETE FROM wp_hwe_cart_items WHERE cart_id (?:= (\d+)|IN \((.+)\))$/', $sql, $m)) {
            $ids = array_map('intval', explode(',', $m[2] ?? $m[1]));
            $this->items = array_values(array_filter($this->items, static fn (array $i): bool => !in_array($i['cart_id'], $ids, true)));
            return 1;
        }
        if (preg_match('/^DELETE FROM wp_hwe_carts WHERE id IN \((.+)\)$/', $sql, $m)) {
            $this->carts = array_diff_key($this->carts, array_flip(array_map('intval', explode(',', $m[1]))));
            return 1;
        }
        if (preg_match("/^UPDATE wp_hwe_carts SET open_key = NULL WHERE id = (\d+) AND last_activity_at = '(.+)'$/", $sql, $m)) {
            return $this->change(
                static fn (array $r): bool => $r['id'] === (int) $m[1] && $r['last_activity_at'] === $m[2],
                ['open_key' => null]
            );
        }
        if (preg_match("/^UPDATE wp_hwe_carts SET purchased_at = '(.+?)', open_key = NULL, excluded = NULL WHERE id = (\d+) AND purchased_at IS NULL$/", $sql, $m)) {
            return $this->change(
                static fn (array $r): bool => $r['id'] === (int) $m[2] && null === $r['purchased_at'],
                ['purchased_at' => $m[1], 'open_key' => null, 'excluded' => null]
            );
        }
        if (preg_match("/^UPDATE wp_hwe_carts SET excluded = '(\w+)', open_key = NULL WHERE id <> (\d+) AND purchased_at IS NULL AND excluded IS NULL AND scope = '(.*?)' AND order_id IN \((.+)\)$/", $sql, $m)) {
            $orders = array_map('intval', explode(',', $m[4]));
            return $this->change(
                static fn (array $r): bool => $r['id'] !== (int) $m[2] && $r['scope'] === $m[3] && null === $r['purchased_at']
                    && null === $r['excluded'] && in_array((int) $r['order_id'], $orders, true),
                ['excluded' => $m[1], 'open_key' => null]
            );
        }
        throw new \LogicException('Sentencia no prevista en el doble: ' . $sql);
    }

    /** @return array<string,mixed>|null */
    public function get_row(string $sql, string $output = 'OBJECT'): ?array
    {
        if ($this->fails()) {
            return null;
        }
        if (!preg_match("/^SELECT .+ FROM wp_hwe_carts WHERE (?:id = (\d+) AND )?open_key = '(\w+)'(?: FOR UPDATE)?$/", $sql, $m)) {
            throw new \LogicException('Lectura no prevista en el doble: ' . $sql);
        }
        foreach ($this->carts as $row) {
            if ($row['open_key'] === $m[2] && ('' === $m[1] || $row['id'] === (int) $m[1])) {
                return $row;
            }
        }
        return null;
    }

    /** @return list<int> */
    public function get_col(string $sql): array
    {
        if ($this->fails()) {
            return [];
        }
        if (preg_match("/^SELECT id FROM wp_hwe_carts WHERE cart_key = '(\w+)'$/", $sql, $m)) {
            return array_keys(array_filter($this->carts, static fn (array $r): bool => $r['cart_key'] === $m[1]));
        }
        if (preg_match("/^SELECT id FROM wp_hwe_carts WHERE last_activity_at < '(.+)' ORDER BY last_activity_at LIMIT (\d+)$/", $sql, $m)) {
            $old = array_filter($this->carts, static fn (array $r): bool => $r['last_activity_at'] < $m[1]);
            return array_slice(array_keys($old), 0, (int) $m[2]);
        }
        throw new \LogicException('Lectura no prevista en el doble: ' . $sql);
    }

    private function fails(): bool
    {
        $this->last_error = $this->down ? 'server has gone away' : '';
        return $this->down;
    }

    private function change(callable $matches, array $data): int
    {
        $count = 0;
        foreach ($this->carts as $id => $row) {
            if ($matches($row)) {
                $this->carts[$id] = array_merge($row, $data);
                $count++;
            }
        }
        return $count;
    }
}
