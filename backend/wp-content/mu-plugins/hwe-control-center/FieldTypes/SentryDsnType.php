<?php

namespace HWE\ControlCenter\FieldTypes;

use HWE\ControlCenter\SaveNotices;

/**
 * DSN de Sentry (`https://<clave>@<host>.sentry.io/<proyecto>`).
 *
 * El DSN NO es un secreto (Sentry lo diseña para viajar en el navegador), así que se
 * persiste como config pública: de ahí lo leen el SDK del navegador, el del servidor y el
 * túnel `/monitoring` del frontend.
 *
 * Se valida la FORMA al guardar:
 *  · `https`, clave pública de 32 caracteres hexadecimales e id de proyecto numérico;
 *  · host `sentry.io` o un subdominio suyo, sin puerto. El túnel del frontend reenvía al
 *    host del DSN: aceptar cualquier host desde el panel permitiría que alguien con acceso
 *    a él usara el frontend para hacer peticiones a la red interna. Un Sentry autoalojado
 *    se configura con la variable `SENTRY_DSN` del despliegue, que manda sobre este campo.
 *
 * Un valor inválido NO se guarda: se conserva el anterior (`SKIP`) y el panel explica por
 * qué (`SaveNotices`). Ni el aviso ni el log incluyen el valor recibido: podría ser otra
 * cosa pegada por error (un token, por ejemplo).
 *
 * La misma forma se comprueba en el frontend (`lib/observability/sentry-dsn.ts`): si una
 * cambia, la otra.
 */
final class SentryDsnType implements FieldType {

    public function id(): string {
        return 'sentry_dsn';
    }

    public function persistence(): string {
        return self::CONFIG;
    }

    public function render(array $field, string $id, string $name, mixed $value, array $path, array $context = []): string {
        $v = esc_attr((string) ($value ?? ''));
        return "<input type=\"text\" id=\"{$id}\" name=\"{$name}\" value=\"{$v}\""
            . " placeholder=\"https://clave@o0.ingest.us.sentry.io/0\""
            . " autocomplete=\"off\" spellcheck=\"false\" class=\"regular-text code\">";
    }

    public function sanitize(array $field, mixed $raw): mixed {
        $value = is_string($raw) ? trim($raw) : '';
        if ($value === '') {
            return '';
        }
        if (self::isValid($value)) {
            return $value;
        }

        SaveNotices::add(__('El DSN de Sentry no se ha guardado y se conserva el anterior: debe tener la forma https://<clave>@<organización>.ingest.sentry.io/<proyecto> (clave pública de 32 caracteres hexadecimales, host de sentry.io y número de proyecto). Cópialo de Sentry → Settings → Client Keys (DSN).', 'hwe'));
        error_log('[hwe] sentry_dsn: se descarta un valor que no tiene la forma de un DSN de Sentry (https, clave pública, host de sentry.io y proyecto numérico); se conserva el anterior.');
        return self::SKIP;
    }

    /** ¿Tiene la forma de un DSN de Sentry con host de `sentry.io`? */
    public static function isValid(string $dsn): bool {
        return (bool) preg_match(
            '#^https://[a-f0-9]{32}@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*sentry\.io/\d{1,12}/?$#i',
            $dsn
        );
    }
}
