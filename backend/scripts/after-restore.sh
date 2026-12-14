#!/bin/sh
# ============================================================================
#  after-restore.sh — Deja WordPress en marcha tras restaurar una copia. Corre DENTRO del
#  servicio `wpcli` (lo llama restore.sh al terminar):
#
#      docker compose run --rm -T wpcli /scripts/after-restore.sh
#
#  Por qué: la copia guarda la base de datos y `uploads`, no `wp-content/plugins`. En un
#  servidor nuevo, `active_plugins` puede apuntar a carpetas que allí no existen (antes de
#  v2.16 los plugins de zip se instalaban con un sufijo aleatorio, `jwt-AbC123`): esos
#  plugins quedaban apagados y el catálogo daba 500 («Cannot query field
#  "productCategories"»).
#
#  Qué hace (idempotente):
#    1. Quita de `active_plugins` las rutas que ya no existen (y lo dice).
#    2. Activa los plugins de los que depende el núcleo (`HWE_REQUIRED_PLUGINS`). Si falta
#       alguno, falla: hay que instalarlo antes (`docker compose run --rm wpcli`, setup.sh).
#    3. Vacía la caché de objetos y pide al frontend revalidar todos los tags, para que la
#       caché de datos de Next no siga sirviendo lo de antes de la restauración.
#
#  Los módulos `hwe-*` no se tocan: los gobierna `wp hwe setup` (clave `modules`).
#  Salida: 0 bien · 1 falta un plugin imprescindible o WordPress no responde.
# ============================================================================
set -eu

WP="${WP:-wp --path=/var/www/html}"
REQUIRED="${HWE_REQUIRED_PLUGINS:-wp-graphql woocommerce wp-graphql-woocommerce wp-graphql-jwt-authentication}"

echo "==> Plugins activos que ya no existen en este servidor…"
# shellcheck disable=SC2016 # El código PHP va entre comillas simples a propósito.
$WP eval '
$active = (array) get_option( "active_plugins", array() );
$valid  = array_values( array_filter( $active, static function ( $p ) {
	return is_string( $p ) && is_file( WP_PLUGIN_DIR . "/" . $p );
} ) );
foreach ( array_diff( $active, $valid ) as $gone ) {
	echo "    retirado de active_plugins: {$gone}\n";
}
if ( $valid !== $active ) {
	update_option( "active_plugins", $valid );
}
'

echo "==> Plugins del núcleo…"
MISSING=""
for plugin in $REQUIRED; do
	if $WP plugin is-installed "$plugin" >/dev/null 2>&1; then
		$WP plugin activate "$plugin" >/dev/null 2>&1 || {
			echo "    ✗ no se pudo activar ${plugin}" >&2
			MISSING="$MISSING $plugin"
			continue
		}
		echo "    ✓ ${plugin}"
	else
		MISSING="$MISSING $plugin"
	fi
done
if [ -n "$MISSING" ]; then
	echo "✗ Faltan plugins imprescindibles:${MISSING}." >&2
	echo "  Instálalos con 'docker compose run --rm wpcli' (setup.sh) y vuelve a ejecutar este script." >&2
	exit 1
fi

echo "==> Caché de objetos y revalidación del frontend…"
$WP cache flush >/dev/null 2>&1 || echo "    (aviso) no se pudo vaciar la caché de objetos"
# shellcheck disable=SC2016
$WP eval '
if ( ! class_exists( "\HWE\ControlCenter\Revalidation" ) ) {
	echo "    (aviso) HWE Control Center no está cargado: revalida a mano desde el panel.\n";
	return;
}
foreach ( \HWE\ControlCenter\Revalidation::allowedTags() as $tag ) {
	\HWE\ControlCenter\Revalidation::trigger( $tag );
}
echo "    revalidación pedida al frontend\n";
' || echo "    (aviso) no se pudo pedir la revalidación: hazlo desde el panel (Control Center → Guardar)"

echo "✓ WordPress listo tras la restauración."
