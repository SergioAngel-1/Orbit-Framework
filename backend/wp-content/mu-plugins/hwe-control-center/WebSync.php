<?php

namespace HWE\ControlCenter;

/**
 * «¿La web ya tiene mi cambio?»: el estado de la última revalidación de la config, en la columna
 * lateral del Control Center.
 *
 * Cada guardado del panel (y `wp hwe setup`, y la importación de config) pide al frontend que
 * invalide `site-config` y espera su respuesta (`Revalidation::confirm`). El resultado se guarda
 * aquí y la tarjeta lo dice en palabras: al día, o qué falló y qué revisar. Sin esto, un secreto
 * que no coincide o una URL interna mal puesta solo se veían en el log, y la web seguía con la
 * config vieja hasta que caducaba su caché.
 *
 * «Comprobar ahora» repite la revalidación sin guardar nada: sirve tras arreglar la causa.
 */
final class WebSync {

    /** Resultado de la última revalidación: `{ok, problem, detail, at}`. */
    private const OPTION = 'hwe_cc_web_sync';

    public const ACTION = 'hwe_web_sync_check';

    public static function register(): void {
        add_action('admin_post_' . self::ACTION, [self::class, 'handleCheck']);
    }

    /** @param array{ok:bool,problem:string,detail:string} $result */
    public static function record(array $result): void {
        update_option(self::OPTION, $result + ['at' => time()], false);
    }

    /** @return array{ok:bool,problem:string,detail:string,at:int}|null Null si nunca se revalidó. */
    public static function last(): ?array {
        $stored = get_option(self::OPTION);
        if (!is_array($stored) || !isset($stored['ok'], $stored['problem'], $stored['at'])) {
            return null;
        }
        return [
            'ok'      => (bool) $stored['ok'],
            'problem' => (string) $stored['problem'],
            'detail'  => (string) ($stored['detail'] ?? ''),
            'at'      => (int) $stored['at'],
        ];
    }

    /**
     * Qué falló y qué revisar, para quien administra la tienda. Vacío si la web lo confirmó.
     *
     * @param array{ok:bool,problem:string,detail:string} $result
     */
    public static function message(array $result): string {
        return match ($result['problem']) {
            ''          => '',
            'no-secret' => __('Falta HWE_REVALIDATION_SECRET en WordPress: la web tarda hasta 5 minutos en mostrar cada cambio.', 'hwe'),
            'signature' => __('El frontend rechazó la petición: HWE_REVALIDATION_SECRET no es igual en WordPress y en el frontend. La web mostrará el cambio cuando caduque su caché (hasta 5 minutos).', 'hwe'),
            'unreachable' => sprintf(
                /* translators: 1: URL interna del frontend, 2: error de red. */
                __('WordPress no llega al frontend en %1$s (%2$s). Revisa HEADLESS_FRONTEND_INTERNAL_URL. La web mostrará el cambio cuando caduque su caché (hasta 5 minutos).', 'hwe'),
                FrontendUrl::internal(),
                $result['detail']
            ),
            default => $result['detail'] === '429'
                ? __('El frontend está limitando las peticiones (HTTP 429). Vuelve a comprobar en un minuto.', 'hwe')
                : sprintf(
                    /* translators: %s: código HTTP. */
                    __('El frontend respondió con un error (HTTP %s). La web mostrará el cambio cuando caduque su caché (hasta 5 minutos).', 'hwe'),
                    $result['detail']
                ),
        };
    }

    /** Tarjeta de estado de la columna lateral del panel. */
    public static function render(): string {
        $last = self::last();

        if ($last === null) {
            $state  = 'unknown';
            $title  = __('Estado de la web sin comprobar', 'hwe');
            $detail = __('Aún no hay ningún guardado registrado.', 'hwe');
        } else {
            /* translators: %s: tiempo transcurrido («3 minutos»). */
            $ago    = sprintf(__('hace %s', 'hwe'), human_time_diff($last['at'], time()));
            $state  = $last['ok'] ? 'ok' : 'error';
            $title  = $last['ok'] ? __('La web está al día', 'hwe') : __('La web no confirmó el último cambio', 'hwe');
            $detail = $last['ok']
                /* translators: %s: «hace 3 minutos». */
                ? sprintf(__('Confirmó el último guardado %s.', 'hwe'), $ago)
                : self::message($last) . ' (' . $ago . ')';
        }

        // El parámetro `_` salta la caché del navegador: la respuesta se cachea 5 minutos y, sin
        // él, abrirla justo después de guardar podía enseñar la config de antes.
        $json = add_query_arg('_', (string) time(), rest_url('hwe/v1/config'));

        $html  = '<div class="hwe-web" data-state="' . esc_attr($state) . '" role="status">';
        $html .= '<p class="hwe-web__title"><span class="hwe-web__dot" aria-hidden="true"></span>' . esc_html($title) . '</p>';
        $html .= '<p class="hwe-web__detail">' . esc_html($detail) . '</p>';
        $html .= '<form class="hwe-web__actions" method="post" action="' . esc_url(admin_url('admin-post.php')) . '">';
        $html .= '<input type="hidden" name="action" value="' . esc_attr(self::ACTION) . '">';
        $html .= wp_nonce_field(self::ACTION, '_wpnonce', true, false);
        $html .= '<button type="submit" class="button button-small">' . esc_html__('Comprobar ahora', 'hwe') . '</button>';
        $html .= '<a href="' . esc_url($json) . '" target="_blank" rel="noopener">' . esc_html__('Config pública (JSON)', 'hwe')
            . '<span class="screen-reader-text"> ' . esc_html__('(se abre en una pestaña nueva)', 'hwe') . '</span></a>';
        $html .= '</form>';
        $html .= '</div>';

        return $html;
    }

    /** «Comprobar ahora»: revalida sin guardar y vuelve al panel, que enseña el resultado. */
    public static function handleCheck(): void {
        if (!current_user_can('manage_options')) {
            wp_die(__('No tienes permiso para acceder a esta página.', 'hwe'));
        }
        check_admin_referer(self::ACTION);

        Revalidation::confirm();

        wp_safe_redirect(admin_url('admin.php?page=hwe-config'));
        exit;
    }
}
