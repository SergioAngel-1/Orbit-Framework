<?php

namespace HWE\ControlCenter;

/**
 * Módulos opcionales del framework.
 *
 * Un módulo es un plugin regular (`wp-content/plugins/hwe-<id>/`) que aporta una funcionalidad
 * que no toda instancia necesita (banners, envío, landings…). La instancia los elige en
 * `instance.config.json` (`modules: [<id>…]`) y `wp hwe setup` activa los listados y desactiva
 * los demás del catálogo. Sin la clave `modules`, el setup no toca ningún plugin.
 *
 * La fuente de verdad en tiempo de ejecución NO es la config almacenada, sino si el plugin
 * está activo: la config pública expone `modules: { <id>: boolean }` calculado al vuelo
 * (ver RestApi). Así un módulo activado a mano en wp-admin también se refleja en el frontend.
 *
 * El catálogo es extensible con el filtro `hwe_modules_catalog` (id → slug de plugin).
 *
 * ELECCIÓN DE LA INSTANCIA. La clave `modules` dice también qué módulos LLEVA la instancia:
 * `wp hwe setup` guarda la lista en la opción `hwe_modules_selected` y, desde entonces, un módulo
 * del catálogo que no esté en ella no existe para este WordPress aunque su carpeta siga en disco:
 * no sale en Plugins (ni en `wp plugin list`), ni en «Módulos» del Control Center, y su
 * activación se rechaza. Sin la opción (instalaciones que nunca pasaron `modules` por el setup)
 * no se filtra nada. Las carpetas las retira del disco, si se quiere, `tools/modules.mjs`
 * (`docs/CREATE_INSTANCE.md`, «Módulos»).
 */
final class Modules {

    /**
     * Tags ISR que se invalidan al activar o desactivar un módulo del catálogo.
     *
     * No basta `site-config`: `memberships` filtra fichas del catálogo (tag `products`) y los
     * niveles (`memberships`) anuncian como disponibles los beneficios que dependen de los
     * módulos `loyalty`/`shipping`. Se revalidan siempre los tres —el BFF los conoce— en vez de
     * mantener una tabla módulo → tags que se quedaría corta al añadir un módulo.
     */
    private const TOGGLE_TAGS = ['site-config', 'products', 'memberships'];

    /** Opción con la lista de módulos que lleva la instancia (la escribe `applySetup()`). */
    public const SELECTION_OPTION = 'hwe_modules_selected';

    /** Ids del catálogo del núcleo: los doce plugins `plugins/hwe-<id>/` del framework. */
    public const CORE_IDS = [
        'banners',
        'shipping',
        'product-landing',
        'landings',
        'consent-log',
        'site-reviews',
        'coupon-rules',
        'customer-identity',
        'external-integration',
        'loyalty',
        'memberships',
        'abandoned-carts',
    ];

    /**
     * Catálogo efectivo: id → slug de plugin.
     *
     * El filtro solo puede AÑADIR ids (un módulo de instancia) o cambiar el slug de uno
     * existente; un id del núcleo eliminado se restaura y una entrada mal formada se descarta,
     * en ambos casos registrándolo. El núcleo siempre sabe qué ids debe exponer.
     *
     * @return array<string,string>
     */
    public static function catalog(): array {
        $catalog = [];
        foreach (self::CORE_IDS as $id) {
            $catalog[$id] = 'hwe-' . $id;
        }

        $filtered = apply_filters('hwe_modules_catalog', $catalog);
        if (!is_array($filtered)) {
            Log::once(
                'modules:not-array',
                sprintf(
                    'el filtro hwe_modules_catalog debe devolver un mapa id → slug (devolvió %s); se usa el catálogo del núcleo.',
                    get_debug_type($filtered)
                )
            );
            return $catalog;
        }

        foreach ($filtered as $id => $slug) {
            if (!is_string($id) || !is_string($slug) || $slug === '') {
                Log::once(
                    'modules:bad-entry',
                    'entrada descartada de hwe_modules_catalog: el id y el slug deben ser texto no vacío.'
                );
                continue;
            }
            if (!array_key_exists($id, $catalog)) {
                $catalog[$id] = $slug;
            } elseif ($catalog[$id] !== $slug) {
                $catalog[$id] = $slug;
            }
        }

        // Un id del núcleo que el filtro elimine se restaura: el núcleo no se puede quitar.
        foreach (self::CORE_IDS as $id) {
            if (!array_key_exists($id, $filtered)) {
                Log::once(
                    'modules:removed:' . $id,
                    sprintf('el módulo «%s» del núcleo fue eliminado por un filtro de hwe_modules_catalog; se restaura (el núcleo no se puede quitar).', $id)
                );
            }
        }

        return $catalog;
    }

    /**
     * Activar o desactivar un módulo a mano (wp-admin → Plugins) cambia `config.modules`:
     * se revalida la config del frontend para que no siga gateando con el estado viejo
     * hasta que caduque la ventana ISR. `wp hwe setup` revalida por su cuenta.
     *
     * Además de la config se invalidan los tags que dependen del estado de los módulos (ver
     * `TOGGLE_TAGS`): el catálogo y los niveles de membresía.
     */
    public static function register(): void {
        add_action('activated_plugin', [self::class, 'onPluginToggled']);
        add_action('deactivated_plugin', [self::class, 'onPluginToggled']);
        add_filter('all_plugins', [self::class, 'hideUnselected']);
        add_action('activate_plugin', [self::class, 'guardActivation'], 0);
    }

    /**
     * Módulos que lleva la instancia, o `null` si nunca se eligió (entonces lleva todos).
     *
     * @return list<string>|null
     */
    public static function selection(): ?array {
        if (!function_exists('get_option')) {
            return null;
        }
        $stored = get_option(self::SELECTION_OPTION, null);
        if (!is_array($stored)) {
            return null;
        }
        return array_values(array_filter($stored, 'is_string'));
    }

    /** ¿Lleva la instancia este módulo? Sin elección guardada, todos. */
    public static function isSelected(string $id): bool {
        $selection = self::selection();
        return $selection === null || in_array($id, $selection, true);
    }

    /**
     * Filtro `all_plugins`: quita de la lista de Plugins (y de `wp plugin list`) los módulos del
     * catálogo que la instancia no lleva.
     *
     * @param mixed $plugins archivo de plugin → cabeceras
     * @return mixed
     */
    public static function hideUnselected($plugins) {
        if (!is_array($plugins) || self::selection() === null) {
            return $plugins;
        }
        foreach (self::catalog() as $id => $slug) {
            if (!self::isSelected($id)) {
                unset($plugins[self::pluginFile($slug)]);
            }
        }
        return $plugins;
    }

    /**
     * Acción `activate_plugin` (antes de incluir el plugin): un módulo que la instancia no lleva
     * no se activa, ni desde wp-admin ni con WP-CLI. Para llevarlo, añádelo a `modules` y vuelve
     * a ejecutar `wp hwe setup`.
     *
     * @param mixed $pluginFile
     */
    public static function guardActivation($pluginFile): void {
        foreach (self::catalog() as $id => $slug) {
            if ($pluginFile === self::pluginFile($slug) && !self::isSelected($id)) {
                Log::once(
                    'modules:not-selected:' . $id,
                    sprintf('se rechazó activar el módulo «%s»: la instancia no lo lleva (clave `modules`).', $id)
                );
                wp_die(sprintf(
                    /* translators: %s: id del módulo */
                    __('El módulo «%s» no forma parte de esta instancia. Añádelo a la clave `modules` de instance.config.json y ejecuta `wp hwe setup`.', 'hwe'),
                    $id
                ));
            }
        }
    }

    /** @param string $pluginFile Ruta relativa del plugin (`hwe-banners/hwe-banners.php`). */
    public static function onPluginToggled($pluginFile): void {
        foreach (self::catalog() as $slug) {
            if ($pluginFile === self::pluginFile($slug)) {
                foreach (self::TOGGLE_TAGS as $tag) {
                    Revalidation::trigger($tag);
                }
                return;
            }
        }
    }

    /** Archivo principal del plugin dentro de `wp-content/plugins/`. */
    public static function pluginFile(string $slug): string {
        return $slug . '/' . $slug . '.php';
    }

    /** ¿Está activo el plugin del módulo? Un id desconocido nunca está activo. */
    public static function isActive(string $id): bool {
        $catalog = self::catalog();
        if (!isset($catalog[$id])) {
            return false;
        }
        if (!function_exists('get_option')) {
            return false;
        }
        $active = (array) get_option('active_plugins', []);
        return in_array(self::pluginFile($catalog[$id]), $active, true);
    }

    /**
     * ¿Está instalado el plugin del módulo (su archivo principal existe en `plugins/`)? Un plugin
     * activo cuenta como instalado. Un id desconocido nunca lo está.
     */
    public static function isInstalled(string $id): bool {
        $catalog = self::catalog();
        if (!isset($catalog[$id]) || !self::isSelected($id)) {
            return false;
        }
        if (self::isActive($id)) {
            return true;
        }
        return is_file(self::pluginsDir() . '/' . self::pluginFile($catalog[$id]));
    }

    /** Carpeta de plugins de WordPress (`WP_PLUGIN_DIR`, o `wp-content/plugins`). */
    private static function pluginsDir(): string {
        if (defined('WP_PLUGIN_DIR')) {
            return rtrim((string) WP_PLUGIN_DIR, '/');
        }
        return defined('WP_CONTENT_DIR') ? rtrim((string) WP_CONTENT_DIR, '/') . '/plugins' : '';
    }

    /**
     * Activa o desactiva el plugin de un módulo desde el panel. Activar y desactivar disparan
     * `activated_plugin`/`deactivated_plugin`, así que la revalidación de `onPluginToggled()` se
     * aplica sola. Quien llama ya comprobó nonce y permisos.
     *
     * @return string Vacío si quedó como se pidió; si no, el motivo (para un aviso).
     */
    public static function setActive(string $id, bool $active): string {
        $catalog = self::catalog();
        if (!isset($catalog[$id])) {
            return __('el módulo no está en el catálogo.', 'hwe');
        }
        if (self::isActive($id) === $active) {
            return '';
        }
        if (!function_exists('activate_plugin') && defined('ABSPATH') && is_file(ABSPATH . 'wp-admin/includes/plugin.php')) {
            require_once ABSPATH . 'wp-admin/includes/plugin.php';
        }
        if (!function_exists('activate_plugin') || !function_exists('deactivate_plugins')) {
            return __('faltan las APIs de plugins de wp-admin.', 'hwe');
        }

        $file = self::pluginFile($catalog[$id]);
        if ($active) {
            $result = activate_plugin($file);
            if (is_wp_error($result)) {
                // Algunos mensajes de WordPress traen enlaces: el aviso del panel es texto plano.
                $message = trim(strip_tags((string) $result->get_error_message()));
                Log::once(
                    'modules:panel-activate-failed:' . $id,
                    sprintf('no se pudo activar el módulo «%s» (%s) desde el panel: %s', $id, $file, $message)
                );
                return $message;
            }
        } else {
            deactivate_plugins($file);
        }

        if (self::isActive($id) !== $active) {
            return $active
                ? __('WordPress no lo dejó activo.', 'hwe')
                : __('WordPress no lo dejó desactivado.', 'hwe');
        }
        return '';
    }

    /** Mapa id → activo, para la config pública. */
    public static function activeMap(): array {
        $map = [];
        foreach (self::catalog() as $id => $slug) {
            $map[$id] = self::isActive($id);
        }
        return $map;
    }

    /**
     * Aplica la lista `modules` de `instance.config.json`: guarda la elección (`selection()`),
     * activa los listados y desactiva los demás módulos del catálogo. Los ids desconocidos se
     * ignoran y se registran.
     *
     * Un módulo que otro plugin activo exige (`Requires Plugins`) NO se desactiva aunque falte en
     * la lista: se conserva (también en la elección) y se avisa, porque apagarlo dejaría a ese
     * plugin sin su dependencia y la tienda podría caerse.
     *
     * Solo funciona donde existen las APIs de plugins de wp-admin (`activate_plugin`,
     * `deactivate_plugins`); fuera de ahí (un test sin ellas, un contexto sin wp-admin) no
     * toca nada y lo registra. Un plugin del catálogo que no esté instalado no aborta el
     * setup: se avisa y se sigue con los demás.
     *
     * @param list<mixed> $wanted Ids deseados, tal como vienen del JSON.
     * @return array{activated:list<string>,deactivated:list<string>,kept:array<string,list<string>>}
     *         `kept`: id conservado → plugins que lo exigen.
     */
    public static function applySetup(array $wanted): array {
        $catalog = self::catalog();
        $keep    = [];
        foreach ($wanted as $id) {
            if (!is_string($id)) {
                continue;
            }
            if (!isset($catalog[$id])) {
                Log::once(
                    'modules:unknown:' . $id,
                    sprintf('módulo «%s» ignorado en la clave `modules`: no está en el catálogo.', $id)
                );
                continue;
            }
            $keep[$id] = true;
        }

        $canManage = function_exists('activate_plugin') && function_exists('deactivate_plugins');
        if (!$canManage) {
            Log::once(
                'modules:no-plugin-api',
                'no se pueden activar/desactivar módulos: faltan las APIs de plugins de wp-admin.'
            );
            return ['activated' => [], 'deactivated' => [], 'kept' => []];
        }

        $kept = self::requiredByActive($catalog, $keep);
        foreach ($kept as $id => $dependents) {
            $keep[$id] = true;
            Log::once(
                'modules:kept:' . $id,
                sprintf(
                    'el módulo «%s» no está en `modules` pero se conserva: lo exige %s (Requires Plugins). Añádelo a `modules` o retira antes ese plugin.',
                    $id,
                    implode(', ', $dependents)
                )
            );
        }

        // La elección se guarda ANTES de activar: `guardActivation()` deja pasar los elegidos.
        $selection = [];
        foreach (array_keys($catalog) as $id) {
            if (isset($keep[$id])) {
                $selection[] = $id;
            }
        }
        if (function_exists('update_option')) {
            update_option(self::SELECTION_OPTION, $selection, true);
        }

        $activated   = [];
        $deactivated = [];
        foreach ($catalog as $id => $slug) {
            $file   = self::pluginFile($slug);
            $active = self::isActive($id);
            if (isset($keep[$id])) {
                if ($active || in_array($id, $activated, true)) {
                    continue;
                }
                $result = activate_plugin($file);
                if (is_wp_error($result)) {
                    Log::once(
                        'modules:activate-failed:' . $id,
                        sprintf(
                            'no se pudo activar el módulo «%s» (%s): %s. Instala el plugin o quítalo de `modules`.',
                            $id,
                            $file,
                            $result->get_error_message()
                        )
                    );
                    continue;
                }
                $activated[] = $id;
            } elseif ($active) {
                deactivate_plugins($file);
                $deactivated[] = $id;
            }
        }

        return ['activated' => $activated, 'deactivated' => $deactivated, 'kept' => $kept];
    }

    /**
     * Módulos activos fuera de `$keep` que algún plugin activo (que no se vaya a desactivar)
     * exige con `Requires Plugins`. Se resuelve hasta un punto fijo: conservar un módulo puede
     * hacer que lo que él exige también se conserve.
     *
     * @param array<string,string> $catalog
     * @param array<string,true>   $keep
     * @return array<string,list<string>> id → archivos de los plugins que lo exigen
     */
    private static function requiredByActive(array $catalog, array $keep): array {
        if (!function_exists('get_plugins')) {
            return [];
        }
        $installed = get_plugins();
        $active    = function_exists('get_option') ? (array) get_option('active_plugins', []) : [];

        $leaving = []; // archivo → id de los módulos que se desactivarían
        foreach ($catalog as $id => $slug) {
            if (!isset($keep[$id]) && self::isActive($id)) {
                $leaving[self::pluginFile($slug)] = $id;
            }
        }

        $kept = [];
        do {
            $changed = false;
            foreach ($active as $file) {
                if (!is_string($file) || isset($leaving[$file])) {
                    continue;
                }
                $requires = (string) ($installed[$file]['RequiresPlugins'] ?? '');
                foreach (array_filter(array_map('trim', explode(',', $requires))) as $slug) {
                    $dep = self::pluginFile($slug);
                    if (isset($leaving[$dep])) {
                        $kept[$leaving[$dep]][] = $file;
                        unset($leaving[$dep]);
                        $changed = true;
                    }
                }
            }
        } while ($changed);

        return $kept;
    }
}
