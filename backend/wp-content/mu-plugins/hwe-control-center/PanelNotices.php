<?php

namespace HWE\ControlCenter;

/**
 * Los avisos de wp-admin (`admin_notices`: los del core, los de plugins y los de la instancia) en
 * la columna lateral del Control Center, en vez de apilados sobre los ajustes.
 *
 * WordPress los imprime antes que la página. Aquí se recogen en un buffer entre `admin_notices` y
 * `all_admin_notices`, y `AdminPage` los pinta dentro de su columna: salen ya en su sitio desde el
 * servidor, sin salto al cargar y también sin JavaScript. Detrás de ellos va `.wp-header-end`, que
 * es donde `common.js` del core lleva los avisos que mueve: así los recogidos no cambian de orden y
 * los que se impriman por otra vía acaban en la misma columna.
 *
 * Solo se engancha al cargar esta pantalla: el resto de wp-admin queda como estaba.
 */
final class PanelNotices {

    private static string $html = '';

    /** Nivel de buffers antes de abrir el propio; `null` si no se está recogiendo. */
    private static ?int $level = null;

    /** Para `load-toplevel_page_hwe-config`. */
    public static function capture(): void {
        add_action('admin_notices', [self::class, 'start'], PHP_INT_MIN);
        add_action('all_admin_notices', [self::class, 'stop'], PHP_INT_MAX);
    }

    public static function start(): void {
        self::$level = ob_get_level();
        ob_start();
    }

    public static function stop(): void {
        if (self::$level === null) {
            return;
        }
        // Un aviso que dejó abierto su propio buffer: su contenido pasa al nuestro.
        while (ob_get_level() > self::$level + 1 && ob_end_flush()) {
            continue;
        }
        if (ob_get_level() > self::$level) {
            self::$html .= (string) ob_get_clean();
        }
        self::$level = null;
    }

    /** El HTML recogido (ya escapado por quien lo imprimió); se entrega una sola vez. */
    public static function take(): string {
        $html       = self::$html;
        self::$html = '';
        return $html;
    }
}
