<?php

namespace HWE\ControlCenter;

/**
 * El grupo «Módulos» del panel: una pestaña por cada módulo del catálogo efectivo
 * (`Modules::catalog()`) cuyo plugin esté INSTALADO. Nadie la escribe a mano: añadir un módulo
 * (del núcleo o de una instancia, con `hwe_modules_catalog`) basta para que salga.
 *
 * Cada pestaña lleva:
 *   · el estado del módulo y un interruptor que ACTIVA o DESACTIVA su plugin al guardar (la
 *     fuente de verdad de un módulo es si su plugin está activo, ver `Modules`); un módulo
 *     `locked` no se puede desactivar desde aquí;
 *   · sus ajustes del esquema, como cualquier pestaña (`PanelLayout`: los de su clave raíz
 *     —`loyalty`, `banners`…— o los que lleven `panel => ['tab' => <id>]`);
 *   · con el módulo activo, los ACCESOS a sus pantallas de wp-admin.
 *
 * Qué dice cada pestaña lo declara el descriptor del módulo. Los del núcleo están aquí; una
 * instancia declara los suyos (o retoca uno del núcleo) con el filtro `hwe_modules_panel`:
 *
 *     add_filter('hwe_modules_panel', function (array $modules): array {
 *         $modules['<id>'] = [
 *             'label'  => 'Etiqueta en la navegación',
 *             'icon'   => 'dashicons-format-audio',      // un dashicon
 *             'intro'  => 'Para qué sirve, en una frase.',
 *             'locked' => true,                          // no desactivable desde el panel
 *             'links'  => [                              // accesos (ruta de wp-admin o URL)
 *                 ['label' => 'Administrar audios', 'url' => 'edit.php?post_type=instance_audio'],
 *             ],
 *         ];
 *         return $modules;
 *     });
 *
 * Un id que no esté en el catálogo se ignora (y se registra); una clave desconocida o mal
 * formada se descarta. Ver `docs/PLUGIN_DEVELOPMENT.md` y `docs/CONFIGURATION.md`.
 */
final class ModulePanel {

    /** Prefijo de la pestaña de un módulo cuyo id ya es el de una pestaña del núcleo (`shipping`). */
    public const TAB_PREFIX = 'module-';

    /** Campo del POST con los interruptores (`hwe_modules[<id>] = 1`). */
    public const FIELD = 'hwe_modules';

    /** Campo del POST con los ids cuyo interruptor se pintó operable (sin él, apagado = no tocar). */
    public const SHOWN_FIELD = 'hwe_modules_shown';

    private const DEFAULT_ICON = 'dashicons-admin-plugins';

    /**
     * Descriptores del núcleo, en el orden de la navegación.
     *
     * @return array<string,array{label:string,icon:string,intro:string,locked:bool,links:list<array{label:string,url:string,capability?:string}>}>
     */
    private static function coreDescriptors(): array {
        return [
            'loyalty' => [
                'label'  => __('Fidelización', 'hwe'),
                'icon'   => 'dashicons-awards',
                'intro'  => __('Puntos, referidos y códigos para premiar a quien vuelve a comprar.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Resumen', 'hwe'), 'url' => 'admin.php?page=hwe-loyalty'],
                    ['label' => __('Movimientos', 'hwe'), 'url' => 'admin.php?page=hwe-loyalty-movements'],
                    ['label' => __('Códigos', 'hwe'), 'url' => 'admin.php?page=hwe-loyalty-codes'],
                ],
            ],
            'memberships' => [
                'label'  => __('Membresías', 'hwe'),
                'icon'   => 'dashicons-id-alt',
                'intro'  => __('Niveles de socio con sus beneficios y su carné.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Niveles', 'hwe'), 'url' => 'admin.php?page=hwe-memberships'],
                    ['label' => __('Socios', 'hwe'), 'url' => 'admin.php?page=hwe-memberships-members'],
                    ['label' => __('Resumen', 'hwe'), 'url' => 'admin.php?page=hwe-memberships-summary'],
                ],
            ],
            'landings' => [
                'label'  => __('Landings', 'hwe'),
                'icon'   => 'dashicons-layout',
                'intro'  => __('Páginas editoriales que se montan por bloques desde este panel.', 'hwe'),
                'locked' => false,
                'links'  => [],
            ],
            'banners' => [
                'label'  => __('Banners', 'hwe'),
                'icon'   => 'dashicons-images-alt2',
                'intro'  => __('Activa los banners de la tienda y gestiona su contenido.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Administrar banners', 'hwe'), 'url' => 'edit.php?post_type=hwe_banner'],
                ],
            ],
            'shipping' => [
                'label'  => __('Tarifas de envío', 'hwe'),
                'icon'   => 'dashicons-car',
                'intro'  => __('Tarifas por ciudad y métodos de envío extra. Sus ajustes están en «Envíos».', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Tarifas de envío', 'hwe'), 'url' => 'edit.php?post_type=hwe_shipping_rate'],
                    ['label' => __('Métodos de envío', 'hwe'), 'url' => 'edit.php?post_type=hwe_shipping_method'],
                ],
            ],
            'site-reviews' => [
                'label'  => __('Reseñas del sitio', 'hwe'),
                'icon'   => 'dashicons-star-filled',
                'intro'  => __('La calificación que el cliente da a su pedido.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Ver reseñas', 'hwe'), 'url' => 'edit.php?post_type=hwe_site_review'],
                ],
            ],
            'coupon-rules' => [
                'label'  => __('Reglas de cupón', 'hwe'),
                'icon'   => 'dashicons-tickets-alt',
                'intro'  => __('Reglas que WooCommerce no trae, como la ventana de validez de un cupón.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Cupones', 'hwe'), 'url' => 'edit.php?post_type=shop_coupon'],
                ],
            ],
            'product-landing' => [
                'label'  => __('Landing de producto', 'hwe'),
                'icon'   => 'dashicons-welcome-learn-more',
                'intro'  => __('Una página de aprendizaje por producto, que se edita en la ficha del producto.', 'hwe'),
                'locked' => false,
                'links'  => [],
            ],
            'customer-identity' => [
                'label'  => __('Documento de identidad', 'hwe'),
                'icon'   => 'dashicons-id',
                'intro'  => __('El documento del cliente (tipo y número), único entre cuentas.', 'hwe'),
                'locked' => false,
                'links'  => [],
            ],
            'consent-log' => [
                'label'  => __('Registro de consentimientos', 'hwe'),
                'icon'   => 'dashicons-privacy',
                'intro'  => __('La prueba de qué eligió cada visitante en el aviso de cookies.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Consentimientos de cookies', 'hwe'), 'url' => 'options-general.php?page=hwe-consent-log'],
                ],
            ],
            'abandoned-carts' => [
                'label'  => __('Carritos abandonados', 'hwe'),
                'icon'   => 'dashicons-cart',
                'intro'  => __('Cuántos carritos no acaban en compra y en qué paso se pierden.', 'hwe'),
                'locked' => false,
                'links'  => [
                    ['label' => __('Ver carritos abandonados', 'hwe'), 'url' => 'admin.php?page=hwe-abandoned-carts'],
                ],
            ],
            'external-integration' => [
                'label'  => __('Integración externa', 'hwe'),
                'icon'   => 'dashicons-rest-api',
                'intro'  => __('Acceso de un integrador externo (ERP, logística) a los pedidos.', 'hwe'),
                'locked' => false,
                'links'  => [],
            ],
        ];
    }

    /**
     * Descriptores efectivos de los módulos del catálogo: los del núcleo, los que declare la
     * instancia con `hwe_modules_panel`, y uno por defecto para un módulo sin declarar. En el
     * orden de la navegación: los del núcleo primero, después los demás en el orden del catálogo.
     *
     * @return array<string,array{label:string,icon:string,intro:string,locked:bool,links:list<array{label:string,url:string,capability:string}>}>
     */
    public static function descriptors(): array {
        $catalog = Modules::catalog();
        $core    = self::coreDescriptors();

        $base = [];
        foreach ($core as $id => $descriptor) {
            if (isset($catalog[$id])) {
                $base[$id] = $descriptor;
            }
        }
        foreach ($catalog as $id => $slug) {
            if (!isset($base[$id])) {
                $base[$id] = [
                    'label'  => ucfirst(str_replace(['-', '_'], ' ', $id)),
                    'icon'   => self::DEFAULT_ICON,
                    'intro'  => '',
                    'locked' => false,
                    'links'  => [],
                ];
            }
        }

        $filtered = apply_filters('hwe_modules_panel', $base);
        if (!is_array($filtered)) {
            Log::once(
                'modules-panel:not-array',
                sprintf('el filtro hwe_modules_panel debe devolver un mapa id → descriptor (devolvió %s); se ignora.', get_debug_type($filtered))
            );
            $filtered = $base;
        }
        foreach ($filtered as $id => $descriptor) {
            if (!isset($base[$id])) {
                Log::once(
                    'modules-panel:unknown:' . (string) $id,
                    sprintf('hwe_modules_panel declara «%s», que no está en el catálogo de módulos (hwe_modules_catalog); se ignora.', (string) $id)
                );
            }
        }

        $result = [];
        foreach ($base as $id => $default) {
            $given       = $filtered[$id] ?? $default;
            $result[$id] = self::normalize((string) $id, is_array($given) ? $given : [], $default);
        }
        return $result;
    }

    /**
     * Sanea un descriptor: cada clave conserva su valor por defecto si llega con otro tipo.
     *
     * @param array<string,mixed> $given
     * @param array<string,mixed> $default
     * @return array{label:string,icon:string,intro:string,locked:bool,links:list<array{label:string,url:string,capability:string}>}
     */
    private static function normalize(string $id, array $given, array $default): array {
        $label = is_string($given['label'] ?? null) && trim($given['label']) !== '' ? trim($given['label']) : (string) $default['label'];
        $icon  = is_string($given['icon'] ?? null) && preg_match('/^dashicons-[a-z0-9-]+$/', $given['icon']) ? $given['icon'] : (string) $default['icon'];
        $intro = is_string($given['intro'] ?? null) ? trim($given['intro']) : (string) $default['intro'];
        $lock  = array_key_exists('locked', $given) ? (bool) $given['locked'] : (bool) $default['locked'];

        $links = [];
        $raw   = is_array($given['links'] ?? null) ? $given['links'] : (array) $default['links'];
        foreach ($raw as $link) {
            $text = is_array($link) && is_string($link['label'] ?? null) ? trim($link['label']) : '';
            $url  = is_array($link) && is_string($link['url'] ?? null) ? trim($link['url']) : '';
            if ($text === '' || $url === '') {
                Log::once('modules-panel:bad-link:' . $id, sprintf('acceso descartado del módulo «%s»: necesita `label` y `url` de texto.', $id));
                continue;
            }
            $links[] = [
                'label'      => $text,
                'url'        => $url,
                'capability' => is_string($link['capability'] ?? null) ? $link['capability'] : '',
            ];
        }

        return ['label' => $label, 'icon' => $icon, 'intro' => $intro, 'locked' => $lock, 'links' => $links];
    }

    /**
     * Clave de pestaña de un módulo: su id, salvo que ya la use una pestaña del núcleo.
     *
     * @param array<string,mixed> $coreTabs Pestañas del núcleo (sin módulos).
     */
    public static function tabKey(string $id, array $coreTabs): string {
        return isset($coreTabs[$id]) ? self::TAB_PREFIX . $id : $id;
    }

    /**
     * Pestañas de los módulos instalados, para `PanelMap::tabs()`.
     *
     * No son `always`: lo que las hace aparecer es la sección de estado que añade `AdminPage`
     * (`sections()`). Así `PanelLayout` sin esas secciones solo pinta las que tienen campos.
     *
     * @param array<string,mixed> $coreTabs Pestañas del núcleo (sin módulos).
     * @return array<string,array<string,mixed>>
     */
    public static function tabs(array $coreTabs): array {
        $tabs = [];
        foreach (self::descriptors() as $id => $d) {
            if (!Modules::isInstalled($id)) {
                continue;
            }
            $tabs[self::tabKey($id, $coreTabs)] = [
                'layer'     => 'business',
                'module'    => true,
                'module_id' => $id,
                'label'     => $d['label'],
                'icon'      => $d['icon'],
                'intro'     => $d['intro'],
                'rest'      => __('Ajustes', 'hwe'),
                'sections'  => [],
            ];
        }
        return $tabs;
    }

    // -------------------------------------------------------------------------
    // Render: secciones de estado y de accesos de cada pestaña de módulo
    // -------------------------------------------------------------------------

    /**
     * Secciones que `AdminPage` añade a cada pestaña de módulo: el estado con su interruptor
     * (primera) y los accesos (última, solo con el módulo activo).
     *
     * @param array<string,array<string,mixed>> $tabs `PanelMap::tabs()`.
     * @return array<string,list<array{title:string,intro:string,html:string,position?:string}>>
     */
    public static function sections(array $tabs): array {
        $descriptors = self::descriptors();
        $canManage   = self::userCanManagePlugins();
        $extras      = [];
        foreach ($tabs as $key => $tab) {
            $id = (string) ($tab['module_id'] ?? '');
            if ($id === '' || !isset($descriptors[$id])) {
                continue;
            }
            $d      = $descriptors[$id];
            $active = Modules::isActive($id);

            $extras[(string) $key][] = [
                'title'    => __('Estado del módulo', 'hwe'),
                'intro'    => '',
                'html'     => self::statusHtml($id, $d, $active, $canManage),
                'position' => 'start',
            ];

            if ($active) {
                $links = self::linksHtml($d['links']);
                if ($links !== '') {
                    $extras[(string) $key][] = [
                        'title' => __('Accesos', 'hwe'),
                        'intro' => __('Las pantallas del módulo en el escritorio de WordPress.', 'hwe'),
                        'html'  => $links,
                    ];
                }
            }
        }
        return $extras;
    }

    private static function userCanManagePlugins(): bool {
        return current_user_can('activate_plugins');
    }

    /** @param array{label:string,locked:bool} $d */
    private static function statusHtml(string $id, array $d, bool $active, bool $canManage): string {
        $lockedOn = $d['locked'] && $active;
        if ($lockedOn) {
            $text = __('Módulo activo. Esta tienda depende de él: no se puede desactivar desde el panel.', 'hwe');
        } elseif ($active) {
            $text = __('Módulo activo.', 'hwe');
        } else {
            $text = __('Módulo desactivado: la tienda no lo usa y sus pantallas no aparecen. Actívalo y guarda para usarlo.', 'hwe');
        }

        $fieldId = 'hwe-module-' . $id;
        $name    = self::FIELD . '[' . $id . ']';
        $operable = !$lockedOn && $canManage;

        $html  = '<div class="hwe-status hwe-status--' . ($active ? 'ok' : 'warn') . '">';
        $html .= '<span class="dashicons dashicons-' . ($active ? 'yes-alt' : 'warning') . '" aria-hidden="true"></span>';
        $html .= '<p>' . esc_html($text) . '</p>';
        $html .= '</div>';

        $html .= '<div class="hwe-field"><div class="hwe-field-control">';
        if ($operable) {
            $html .= '<input type="hidden" name="' . esc_attr(self::SHOWN_FIELD) . '[]" value="' . esc_attr($id) . '">';
        }
        $html .= '<label class="hwe-toggle">';
        $html .= '<input type="checkbox" id="' . esc_attr($fieldId) . '"'
            . ($operable ? ' name="' . esc_attr($name) . '" value="1"' : ' disabled')
            . ($active ? ' checked' : '') . '>';
        $html .= '<span class="hwe-toggle-track"><span class="hwe-toggle-thumb"></span></span>';
        $html .= '<span class="hwe-toggle-label">' . esc_html__('Módulo activo', 'hwe') . '</span>';
        $html .= '</label>';
        if ($lockedOn) {
            $html .= '<p class="description">' . esc_html__('Lo exige la instancia: su contenido depende de este módulo.', 'hwe') . '</p>';
        } elseif (!$canManage) {
            $html .= '<p class="description">' . esc_html__('Activar o desactivar módulos exige el permiso de gestionar plugins.', 'hwe') . '</p>';
        } else {
            $html .= '<p class="description">' . esc_html__('Activa o desactiva el plugin del módulo al guardar. Sus datos se conservan al desactivarlo.', 'hwe') . '</p>';
        }
        $html .= '</div></div>';

        return $html;
    }

    /** @param list<array{label:string,url:string,capability:string}> $links */
    private static function linksHtml(array $links): string {
        $buttons = '';
        foreach ($links as $link) {
            if ($link['capability'] !== '' && !current_user_can($link['capability'])) {
                continue;
            }
            $url      = preg_match('#^https?://#i', $link['url']) ? $link['url'] : admin_url(ltrim($link['url'], '/'));
            $buttons .= '<a href="' . esc_url($url) . '" class="button button-secondary">' . esc_html($link['label']) . '</a>';
        }
        return $buttons === '' ? '' : '<div class="hwe-actions">' . $buttons . '</div>';
    }

    // -------------------------------------------------------------------------
    // Guardado: los interruptores activan o desactivan el plugin
    // -------------------------------------------------------------------------

    /**
     * Aplica los interruptores del POST. Solo toca los módulos cuyo interruptor se pintó operable
     * (`hwe_modules_shown[]`), que estén instalados y, para desactivar, que no sean `locked`.
     * Exige el permiso de activar plugins (además del del panel, que ya comprobó quien llama, igual
     * que el nonce del formulario).
     *
     * @param array<string,mixed> $post `$_POST` sin barras.
     * @return array{activated:list<string>,deactivated:list<string>,failed:array<string,string>,denied:bool}
     *         ids por resultado; `failed`: id → motivo.
     */
    public static function applyFromPost(array $post): array {
        $result = ['activated' => [], 'deactivated' => [], 'failed' => [], 'denied' => false];
        $shown  = $post[self::SHOWN_FIELD] ?? null;
        if (!is_array($shown) || $shown === []) {
            return $result;
        }
        if (!self::userCanManagePlugins()) {
            $result['denied'] = true;
            return $result;
        }

        $wanted      = is_array($post[self::FIELD] ?? null) ? $post[self::FIELD] : [];
        $descriptors = self::descriptors();
        foreach (array_unique(array_filter($shown, 'is_string')) as $id) {
            if (!isset($descriptors[$id]) || !Modules::isInstalled($id)) {
                continue;
            }
            $want   = !empty($wanted[$id]) && $wanted[$id] !== '0';
            $active = Modules::isActive($id);
            if ($want === $active) {
                continue;
            }
            if (!$want && $descriptors[$id]['locked']) {
                continue;
            }
            $error = Modules::setActive($id, $want);
            if ($error !== '') {
                $result['failed'][$id] = $error;
                continue;
            }
            $result[$want ? 'activated' : 'deactivated'][] = $id;
        }
        return $result;
    }

    /**
     * Avisos del resultado de `applyFromPost()`.
     *
     * @param array{activated:list<string>,deactivated:list<string>,failed:array<string,string>,denied:bool} $result
     */
    public static function notices(array $result): string {
        if (!$result['denied'] && $result['activated'] === [] && $result['deactivated'] === [] && $result['failed'] === []) {
            return '';
        }
        $labels = array_map(static fn (array $d): string => $d['label'], self::descriptors());
        $name   = static fn (string $id): string => $labels[$id] ?? $id;
        $html   = '';

        if ($result['denied']) {
            $html .= AdminNotices::notice('warning', __('Los módulos no se tocaron: activar o desactivar plugins exige ese permiso.', 'hwe'));
        }
        if ($result['activated'] !== []) {
            /* translators: %s: módulos activados, separados por comas */
            $html .= AdminNotices::notice('success', sprintf(__('Módulos activados: %s.', 'hwe'), implode(', ', array_map($name, $result['activated']))));
        }
        if ($result['deactivated'] !== []) {
            /* translators: %s: módulos desactivados, separados por comas */
            $html .= AdminNotices::notice('success', sprintf(__('Módulos desactivados: %s.', 'hwe'), implode(', ', array_map($name, $result['deactivated']))));
        }
        foreach ($result['failed'] as $id => $reason) {
            /* translators: 1: módulo, 2: motivo que da WordPress */
            $html .= AdminNotices::notice('warning', sprintf(__('El módulo «%1$s» sigue como estaba: %2$s', 'hwe'), $name((string) $id), $reason));
        }
        return $html;
    }
}
