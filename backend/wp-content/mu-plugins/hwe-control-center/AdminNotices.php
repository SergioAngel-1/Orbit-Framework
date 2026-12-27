<?php

namespace HWE\ControlCenter;

/**
 * Avisos del panel (éxito/error) con el markup de admin notices de WordPress.
 *
 * Vive aparte para que el render (`AdminPage`) y el guardado (`AdminSave`) compartan la
 * misma presentación sin duplicarla.
 */
final class AdminNotices {

    /**
     * Resultado de una acción del panel. `inline` evita que `common.js` lo mueva a la columna
     * lateral con los demás avisos, y el `role` hace que un lector de pantalla lo anuncie.
     */
    public static function notice(string $type, string $message): string {
        return sprintf(
            '<div class="notice notice-%s inline is-dismissible" role="%s"><p>%s</p></div>',
            esc_attr($type),
            $type === 'error' ? 'alert' : 'status',
            esc_html($message)
        );
    }
}
