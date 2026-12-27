<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

/** `$wpdb` mínimo sobre una base de datos real, solo con lo que usan `Metrics` y sus pruebas. */
final class MysqlWpdb
{
    public string $prefix = 'wp_';
    public string $posts = 'wp_posts';
    public string $last_error = '';
    private \mysqli $db;

    public function __construct(string $socket)
    {
        mysqli_report(MYSQLI_REPORT_OFF);
        $this->db = new \mysqli('localhost', 'root', '', '', 0, $socket);
        if ($this->db->connect_errno) {
            throw new \RuntimeException($this->db->connect_error);
        }
        $this->run('CREATE DATABASE IF NOT EXISTS hwe_metrics_test CHARACTER SET utf8mb4');
        $this->db->select_db('hwe_metrics_test');
        // Más estricto que WordPress, que quita ONLY_FULL_GROUP_BY.
        $this->run("SET SESSION sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES'");
    }

    public function get_charset_collate(): string
    {
        return 'DEFAULT CHARACTER SET utf8mb4';
    }

    public function run(string $sql): void
    {
        if (false === $this->db->query($sql)) {
            throw new \RuntimeException($this->db->error . ' en ' . $sql);
        }
    }

    public function insert(string $table, array $row): void
    {
        $values = array_map(fn ($v): string => null === $v ? 'NULL' : "'" . $this->db->real_escape_string((string) $v) . "'", $row);
        $this->run("INSERT INTO {$table} (" . implode(',', array_keys($row)) . ') VALUES (' . implode(',', $values) . ')');
    }

    public function prepare(string $sql, array $args): string
    {
        return preg_replace_callback('/%[ds]/', function (array $m) use (&$args): string {
            $value = array_shift($args);
            return '%d' === $m[0] ? (string) (int) $value : "'" . $this->db->real_escape_string((string) $value) . "'";
        }, $sql);
    }

    /** @return list<array<string,mixed>> */
    public function get_results(string $sql, string $output): array
    {
        $result = $this->db->query($sql);
        $this->last_error = false === $result ? $this->db->error : '';
        return false === $result ? [] : $result->fetch_all(MYSQLI_ASSOC);
    }
}
