<?php

namespace HWE\ControlCenter;

/**
 * Avisos que un tipo de campo deja durante un guardado (p. ej. «este valor no se guardó
 * porque…»). El saneado de un tipo devuelve solo el valor; si además tiene que explicar
 * por qué descartó lo recibido, lo apunta aquí y quien guarda lo muestra: wp-admin como
 * aviso del panel (`AdminSave::handle`) y `wp hwe setup` como `WP_CLI::warning`.
 *
 * Vive en memoria durante la petición: `pull()` los devuelve y vacía la lista.
 */
final class SaveNotices {

    /** @var list<string> */
    private static array $messages = [];

    public static function add(string $message): void {
        self::$messages[] = $message;
    }

    /** @return list<string> Los avisos pendientes, en orden; la lista queda vacía. */
    public static function pull(): array {
        $messages       = self::$messages;
        self::$messages = [];
        return $messages;
    }
}
