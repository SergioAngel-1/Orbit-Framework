<?php

namespace HWE\ControlCenter;

// La firma interna (`hwe_internal_signature_headers()`): la carga también headless-config.php.
require_once dirname(__DIR__) . '/hwe-bff-secret.php';

/**
 * Dispara la revalidación ISR de un tag en el frontend Next.js.
 *
 * Usa la URL del frontend para llamadas servidor a servidor
 * (`FrontendUrl::internal()`: `HEADLESS_FRONTEND_INTERNAL_URL` y, si no, la pública) y
 * firma la petición con HWE_REVALIDATION_SECRET (compartido con el BFF) para que el
 * endpoint `/api/revalidate` confíe en la petición.
 *
 * TAGS. El núcleo acepta los suyos (`site-config`, `products`, `memberships`, `banners`, `posts` y
 * `menus`); una instancia o un módulo registra los suyos con el filtro `hwe_revalidation_tags` y el
 * frontend debe declararlos también (ver mu-plugins/instance/README.md). Un tag no registrado no se
 * envía: el frontend lo rechazaría.
 *
 * SIN FALLOS SILENCIOSOS. Si falta el secreto, o se pide un tag no registrado, no se envía nada
 * y se registra el motivo (una vez por proceso): antes la revalidación «se omitía
 * silenciosamente» y el sitio seguía sirviendo la config vieja sin que nada lo dijera.
 */
class Revalidation {

    /**
     * Tags que acepta el núcleo: la config, el catálogo de productos, las membresías, los
     * banners, las entradas del blog y los menús de navegación.
     *
     * `products` y `memberships` son del núcleo aunque sus datos los sirvan módulos: al APAGAR el
     * módulo que los registra hay que poder invalidarlos igualmente, porque lo cacheado en el
     * frontend con ese tag sigue ahí (ver `Modules::onPluginToggled`).
     */
    private const CORE_TAGS = ['site-config', 'products', 'memberships', 'banners', 'posts', 'menus'];

    /** Formato de un tag: minúsculas, dígitos, punto, guion y guion bajo; hasta 64 caracteres. */
    private const TAG_PATTERN = '/^[a-z0-9][a-z0-9._-]{0,63}$/';

    /**
     * Tags que se pueden revalidar: los del núcleo más los del filtro `hwe_revalidation_tags`.
     * Se descartan (y se avisa) los que no son texto o no cumplen el formato; los del núcleo
     * siempre están, aunque un filtro los quite.
     *
     * @return list<string>
     */
    public static function allowedTags(): array {
        $filtered = apply_filters('hwe_revalidation_tags', self::CORE_TAGS);

        if (!is_array($filtered)) {
            Log::once(
                'tags:not-array',
                sprintf(
                    'el filtro hwe_revalidation_tags debe devolver una lista de tags (devolvió %s); solo se aceptan los del núcleo.',
                    get_debug_type($filtered)
                )
            );
            return self::CORE_TAGS;
        }

        $tags = array_fill_keys(self::CORE_TAGS, true);
        foreach ($filtered as $tag) {
            if (!is_string($tag) || preg_match(self::TAG_PATTERN, $tag) !== 1) {
                Log::once(
                    'tags:bad:' . (is_scalar($tag) ? (string) $tag : get_debug_type($tag)),
                    sprintf(
                        'tag descartado de hwe_revalidation_tags: %s (formato: minúsculas, dígitos, «.», «-» o «_», máximo 64 caracteres).',
                        is_scalar($tag) ? '«' . (string) $tag . '»' : get_debug_type($tag)
                    )
                );
                continue;
            }
            $tags[$tag] = true;
        }

        return array_keys($tags);
    }

    /**
     * Pide al frontend que invalide `$tag` (por defecto la config del sitio) sin esperar la
     * respuesta: lo usan los guardados de contenido (productos, menús, entradas…), que no deben
     * frenar wp-admin por una llamada al frontend.
     */
    public static function trigger(string $tag = 'site-config'): void {
        self::send($tag, false);
    }

    /**
     * Revalida la config del sitio ESPERANDO a que el frontend lo confirme. Lo usan el guardado
     * del Control Center (`AdminSave::persist`) y «Comprobar ahora» de la cabecera del panel: el
     * resultado se guarda en `WebSync`, que dice en el panel si la web tomó el cambio, y un fallo
     * se registra en el log.
     *
     * @return array{ok:bool,problem:string,detail:string}
     *         `problem`: '' (confirmado), `no-secret`, `unreachable`, `signature` o `http`;
     *         `detail`: el error de red o el código HTTP.
     */
    public static function confirm(): array {
        $response = self::send('site-config', true);

        if ($response === null) {
            $result = ['ok' => false, 'problem' => 'no-secret', 'detail' => ''];
        } elseif (is_wp_error($response)) {
            $result = ['ok' => false, 'problem' => 'unreachable', 'detail' => $response->get_error_message()];
        } else {
            $code   = (int) wp_remote_retrieve_response_code($response);
            $result = match (true) {
                $code >= 200 && $code < 300 => ['ok' => true, 'problem' => '', 'detail' => ''],
                $code === 401               => ['ok' => false, 'problem' => 'signature', 'detail' => '401'],
                default                     => ['ok' => false, 'problem' => 'http', 'detail' => (string) $code],
            };
        }

        if (!$result['ok'] && $result['problem'] !== 'no-secret') {
            // `no-secret` ya lo registró `send()`.
            Log::once(
                'revalidation:confirm',
                sprintf(
                    'el frontend no confirmó la revalidación de la config (%s%s): la web mostrará el cambio cuando caduque su caché (hasta 5 minutos).',
                    $result['problem'],
                    $result['detail'] !== '' ? ': ' . $result['detail'] : ''
                )
            );
        }

        WebSync::record($result);
        return $result;
    }

    /**
     * Envía la petición firmada a `/api/revalidate`.
     *
     * @return array<string,mixed>|\WP_Error|null La respuesta de `wp_remote_post`, o null si no se
     *                                            envió nada (el motivo queda en el log).
     */
    private static function send(string $tag, bool $wait): array|\WP_Error|null {
        $secret = defined('HWE_REVALIDATION_SECRET') ? HWE_REVALIDATION_SECRET : '';
        if ($secret === '') {
            Log::once(
                'revalidation:no-secret',
                'HWE_REVALIDATION_SECRET no está definido: no se revalida el frontend, así que los cambios pueden tardar hasta 5 minutos en verse.'
            );
            return null;
        }

        if (!in_array($tag, self::allowedTags(), true)) {
            Log::once(
                'revalidation:tag:' . $tag,
                sprintf('revalidación omitida: el tag «%s» no está registrado en el filtro hwe_revalidation_tags.', $tag)
            );
            return null;
        }

        $body = json_encode(['tag' => $tag, 'source' => 'hwe-control-center'], JSON_THROW_ON_ERROR);
        $url  = FrontendUrl::internal() . '/api/revalidate';

        return wp_remote_post($url, [
            // Esperando, el guardado del panel no debe colgarse si el frontend no responde.
            'timeout'  => $wait ? 5 : 8,
            'blocking' => $wait,
            // Firma interna con hora (`hwe-bff-secret.php`). Hasta la v2.21.0 viaja también la
            // antigua `X-HWE-Signature` (HMAC del cuerpo), para un frontend aún sin actualizar.
            'headers'  => array_merge(
                ['Content-Type' => 'application/json'],
                \hwe_internal_signature_headers('POST', $url, $body),
                \hwe_internal_legacy_secret_enabled()
                    ? ['X-HWE-Signature' => 'sha256=' . hash_hmac('sha256', $body, $secret)]
                    : []
            ),
            'body'     => $body,
        ]);
    }
}
