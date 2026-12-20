<?php

declare(strict_types=1);

namespace HWE\Tests;

/**
 * Qué plugins de módulo del framework (`plugins/hwe-<id>/`) están en disco.
 *
 * En una instancia, `node tools/modules.mjs apply` deja cada módulo no elegido solo con su
 * README.md (docs/CREATE_INSTANCE.md §3). Los tests que cargan o leen el código de ese módulo
 * se SALTAN (no pasan ni fallan): `TestCase::loadOwnFile()` lo hace solo con cualquier ruta
 * bajo `plugins/hwe-<id>/`, `TestCase::requireModules()` lo pide de forma explícita a los
 * tests que leen el código por su cuenta (`file_get_contents`, `require_once`), y el atributo
 * `#[RequiresModules(...)]` lo declara en los que usan los plugins en disco como datos (el
 * catálogo de módulos instalados del Control Center).
 *
 * Criterio de «ausente»: no existe el archivo principal `plugins/hwe-<id>/hwe-<id>.php`. En el
 * repo del framework están todos, así que aquí no se salta nada.
 */
final class Modules
{
    /** Ruta del archivo principal del módulo `<id>` (sin el prefijo `hwe-`). */
    public static function mainFile(string $id, ?string $wpContentDir = null): string
    {
        return ($wpContentDir ?? HWE_WP_CONTENT_DIR) . "/plugins/hwe-$id/hwe-$id.php";
    }

    public static function present(string $id, ?string $wpContentDir = null): bool
    {
        return is_file(self::mainFile($id, $wpContentDir));
    }

    /**
     * Módulo al que pertenece una ruta relativa a wp-content/ (`plugins/hwe-loyalty/…` →
     * `loyalty`), o null si no es de un plugin de módulo. Los plugins de instancia
     * (`hwe-instance-*`) no son módulos del framework: nunca se saltan.
     */
    public static function fromPath(string $relativeToWpContent): ?string
    {
        if (preg_match('#^plugins/hwe-([a-z0-9-]+)/#', ltrim($relativeToWpContent, '/'), $m) !== 1) {
            return null;
        }
        return str_starts_with($m[1], 'instance-') ? null : $m[1];
    }

    /** Motivo del salto, el que muestra PHPUnit junto al test saltado. */
    public static function skipReason(string $id): string
    {
        return "Módulo «{$id}» fuera del disco (no existe plugins/hwe-{$id}/hwe-{$id}.php; tools/modules.mjs).";
    }
}
