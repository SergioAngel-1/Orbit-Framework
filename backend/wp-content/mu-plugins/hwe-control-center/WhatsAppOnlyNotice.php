<?php

namespace HWE\ControlCenter;

/**
 * Aviso de wp-admin para «Únicamente pagos por WhatsApp» (`payments.whatsapp_only`) sin número.
 *
 * En ese modo la tienda no tiene checkout: el carrito se envía por WhatsApp al número de Redes
 * (`social.whatsapp`). Sin número el cliente no tiene cómo pedir, y el frontend trata el modo como
 * no operativo (no ofrece ni el checkout ni el envío por WhatsApp). El aviso lo dice en cada
 * pantalla del panel hasta que se rellene el número o se apague el modo.
 *
 * El modo solo cuenta con `payments.whatsapp_enabled` encendido: el panel esconde la casilla sin
 * él (`show_if`), pero un valor guardado antes sigue en la base de datos, así que la lectura repite
 * la condición (igual que `isWhatsAppOnly` en `frontend/src/lib/payments/checkout-options.ts`).
 */
final class WhatsAppOnlyNotice {

    public static function register(): void {
        add_action('admin_notices', [self::class, 'maybeWarn']);
    }

    /** ¿Está encendido el modo? (con el link de pago por WhatsApp activo). */
    public static function active(): bool {
        return (bool) Storage::get(['payments', 'whatsapp_enabled'], false)
            && (bool) Storage::get(['payments', 'whatsapp_only'], false);
    }

    /** ¿Modo encendido sin número de WhatsApp en Redes? */
    public static function missingNumber(): bool {
        return self::active() && trim((string) Storage::get(['social', 'whatsapp'], '')) === '';
    }

    public static function maybeWarn(): void {
        if (!current_user_can('manage_woocommerce') || !self::missingNumber()) {
            return;
        }
        printf(
            '<div class="notice notice-warning"><p>%s</p></div>',
            esc_html(__('HWE: «Únicamente pagos por WhatsApp» está activado, pero no hay número de WhatsApp en HWE Control Center → Redes. Sin él los clientes no pueden enviar su pedido: rellena el número o apaga el modo para volver al checkout.', 'hwe'))
        );
    }
}
