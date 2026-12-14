<?php
/**
 * repack-plugin-zip.php — Reempaqueta el .zip de un plugin para que se instale en una
 * carpeta ESTABLE: `wp-content/plugins/<slug>/`.
 *
 * Uso (CLI):  php repack-plugin-zip.php <entrada.zip> <slug> <salida.zip>
 * Imprime el nombre del fichero principal del plugin (el .php con «Plugin Name:»).
 *
 * Por qué: varios releases de GitHub traen los ficheros en la RAÍZ del zip
 * (WPGraphQL JWT, WooGraphQL), y un «zipball» trae una carpeta con el nombre del
 * commit. WordPress instala entonces en una carpeta que depende del nombre temporal
 * de la descarga (`jwt-AbC123`) o del commit: cambia en cada instalación. La copia de
 * seguridad no guarda `wp-content/plugins`, así que al restaurar en un servidor nuevo
 * `active_plugins` apuntaba a carpetas que no existían y el catálogo daba 500. Con una
 * única carpeta de primer nivel llamada `<slug>`, WordPress instala siempre en
 * `plugins/<slug>/`.
 *
 * Si todas las entradas cuelgan de una única carpeta, se le quita ese nivel. Una
 * entrada con ruta absoluta o con `..` aborta (el zip no es de fiar).
 *
 * Salida: 0 bien · 1 error (mensaje en stderr) · 64 uso incorrecto.
 */

declare(strict_types=1);

/**
 * @return array{main: string} Fichero principal del plugin (ruta relativa a `<slug>/`).
 * @throws RuntimeException Si el zip no se puede leer, no es seguro o no es un plugin.
 */
function hwe_repack_plugin_zip(string $input, string $slug, string $output): array
{
    if (!preg_match('/^[a-z0-9][a-z0-9._-]*$/', $slug)) {
        throw new RuntimeException("slug no válido: {$slug}");
    }
    $in = new ZipArchive();
    if ($in->open($input) !== true) {
        throw new RuntimeException("no se pudo abrir el zip: {$input}");
    }

    $names = [];
    for ($i = 0; $i < $in->numFiles; $i++) {
        $name = (string) $in->getNameIndex($i);
        $normalized = str_replace('\\', '/', $name);
        if ($normalized === '' || str_starts_with($normalized, '/') || preg_match('#(^|/)\.\.(/|$)#', $normalized) || preg_match('/^[A-Za-z]:/', $normalized)) {
            throw new RuntimeException("entrada insegura en el zip: {$name}");
        }
        $names[$i] = $normalized;
    }
    if ($names === []) {
        throw new RuntimeException('el zip está vacío');
    }

    // ¿Todo cuelga de una sola carpeta? Entonces se quita ese nivel.
    $tops = array_unique(array_map(static fn (string $n): string => explode('/', $n, 2)[0], $names));
    $strip = '';
    if (count($tops) === 1) {
        $top = reset($tops);
        $isDir = false;
        foreach ($names as $n) {
            if (str_starts_with($n, $top . '/')) {
                $isDir = true;
                break;
            }
        }
        if ($isDir) {
            $strip = $top . '/';
        }
    }

    $out = new ZipArchive();
    if ($out->open($output, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        throw new RuntimeException("no se pudo crear el zip: {$output}");
    }
    $out->addEmptyDir($slug);

    $main = null;
    foreach ($names as $i => $name) {
        $relative = $strip !== '' ? substr($name, strlen($strip)) : $name;
        if ($relative === '' || $relative === false) {
            continue;
        }
        if (str_ends_with($relative, '/')) {
            $out->addEmptyDir($slug . '/' . rtrim($relative, '/'));
            continue;
        }
        $content = $in->getFromIndex($i);
        if ($content === false) {
            throw new RuntimeException("no se pudo leer {$name}");
        }
        $out->addFromString($slug . '/' . $relative, $content);
        if ($main === null && !str_contains($relative, '/') && str_ends_with($relative, '.php')
            && preg_match('/^[ \t\/*#@]*Plugin Name:/mi', substr($content, 0, 8192))) {
            $main = $relative;
        }
    }
    $in->close();
    if (!$out->close()) {
        throw new RuntimeException("no se pudo escribir el zip: {$output}");
    }
    if ($main === null) {
        @unlink($output);
        throw new RuntimeException('el zip no contiene un plugin (ningún .php de primer nivel con «Plugin Name:»)');
    }
    return ['main' => $main];
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    if (count($argv) !== 4) {
        fwrite(STDERR, "Uso: php repack-plugin-zip.php <entrada.zip> <slug> <salida.zip>\n");
        exit(64);
    }
    try {
        $result = hwe_repack_plugin_zip($argv[1], $argv[2], $argv[3]);
        echo $result['main'], "\n";
        exit(0);
    } catch (Throwable $e) {
        fwrite(STDERR, 'repack-plugin-zip: ' . $e->getMessage() . "\n");
        exit(1);
    }
}
