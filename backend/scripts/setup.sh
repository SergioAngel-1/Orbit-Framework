#!/bin/sh
# ============================================================================
#  setup.sh — Instalación y configuración automática de WordPress Headless
#  Se ejecuta dentro del contenedor `wpcli`:
#      docker compose run --rm wpcli
#
#  Realiza:
#    1. Espera a que la base de datos y los archivos de WP estén listos.
#    2. Instala WordPress (core) si aún no está instalado.
#    3. Instala y activa los plugins headless: WPGraphQL, JWT Auth y CORS.
#    4. Configura permalinks "pretty" (requisito de WPGraphQL).
#    5. Limpia plugins/themes (y, en una instalación nueva, el contenido) de ejemplo.
#    6. Crea los webhooks de WooCommerce que falten (pedidos y catálogo).
#    7. Genera datos demo más ricos (categorías, productos variables).
#    8. Configura impuestos y método de envío básico.
#    9. Aplica la configuración de marca/diseño de la instancia (HWE Control
#       Center) desde instance.config.json, si existe (ver docs/CREATE_INSTANCE.md).
# ============================================================================

set -e

HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
# shellcheck source=lib/verified-download.sh
. "$HERE/lib/verified-download.sh"

WP="wp --path=/var/www/html --allow-root"
# SHA256 de los plugins descargados de GitHub. Una descarga cuyo hash NO coincide no se
# instala (ver lib/verified-download.sh). Como las versiones, se pueden sobrescribir por
# entorno para subir de versión de forma controlada: cambia SIEMPRE ambos a la vez.
JWT_AUTH_SHA256="${JWT_AUTH_SHA256:-37e7bcc573fdd74a6cf60475b01285e62e62fa9bd5684c1f6a365a6e2bce47d8}"
WOOGRAPHQL_SHA256="${WOOGRAPHQL_SHA256:-202099867ce7b7bc9e1d5ed133096a534f11259f6a465732ec6e24b8e9d0d5b2}"
WPGRAPHQL_CORS_SHA256="${WPGRAPHQL_CORS_SHA256:-64b2593644dd08859ac3654a9c2f260e31238aa94258210b35b3c7248411c1b6}"

# ----------------------------------------------------------------------------
#  VERSIONES FIJADAS de los plugins de wp.org (fuente única de verdad).
#  Reproducibilidad: por defecto se instala una versión CONCRETA alineada con
#  docs/COMPATIBILITY.md (no "la última"). Cada una es overridable por entorno
#  para subir de versión de forma controlada (probar en staging primero).
#  Si una versión fijada no existiera en wp.org, se degrada a la última estable
#  con un AVISO (no rompe el primer arranque).
# ----------------------------------------------------------------------------
WPGRAPHQL_VERSION="${WPGRAPHQL_VERSION:-2.27.1}"
WOOCOMMERCE_VERSION="${WOOCOMMERCE_VERSION:-11.3.0}"
WOOGRAPHQL_WPORG_VERSION="${WOOGRAPHQL_WPORG_VERSION:-1.0.3}"
REDISCACHE_VERSION="${REDISCACHE_VERSION:-2.8.0}"

# Carpeta de plugins (se puede cambiar por entorno para las pruebas).
PLUGINS_DIR="${HWE_PLUGINS_DIR:-/var/www/html/wp-content/plugins}"

# Instala un plugin desde un .zip de GitHub SOLO si su SHA-256 coincide con el fijado.
# Descarga a un directorio temporal propio (WP-CLI reconoce un archivo local por su
# extensión .zip). Devuelve 0 si lo instaló; distinto de 0 si no, sin instalar NADA.
#
# El primer argumento es el SLUG, y el plugin queda SIEMPRE en `plugins/<slug>/`: el zip
# verificado se reempaqueta con esa carpeta (lib/repack-plugin-zip.php). Sin eso, los zips
# con los ficheros en la raíz acababan en una carpeta con el nombre temporal de la descarga
# (`jwt-AbC123`), distinta en cada servidor, y al restaurar una copia en otro servidor
# `active_plugins` apuntaba a carpetas inexistentes (catálogo en 500). Las copias del mismo
# plugin en otra carpeta (instalaciones anteriores) se desactivan antes (dos copias activas
# darían un error fatal por clases repetidas) y se borran si la nueva se instala; si no, se
# reactivan.
install_github_zip_verified() {
	_gh_name="$1"
	_gh_url="$2"
	_gh_sha="$3"
	_gh_dir="$(mktemp -d)"
	_gh_download="$_gh_dir/download.zip"
	_gh_zip="$_gh_dir/$_gh_name.zip"
	_gh_rc=1
	if hwe_download_verified "$_gh_url" "$_gh_sha" "$_gh_download"; then
		if _gh_main="$(php "$HERE/lib/repack-plugin-zip.php" "$_gh_download" "$_gh_name" "$_gh_zip")"; then
			_gh_strays="$(stray_plugin_copies "$_gh_name" "$_gh_main")"
			for _gh_stray in $_gh_strays; do
				$WP plugin deactivate "$_gh_stray" >/dev/null 2>&1 || true
			done
			if $WP plugin install "$_gh_zip" --activate --force; then
				_gh_rc=0
				for _gh_stray in $_gh_strays; do
					echo "    (retirada la copia anterior de ${_gh_name} en plugins/${_gh_stray}/)"
					$WP plugin delete "$_gh_stray" >/dev/null 2>&1 || rm -rf "${PLUGINS_DIR:?}/$_gh_stray"
				done
			else
				_gh_rc=$?
				# La instalación nueva falló: la copia anterior vuelve a quedar activa.
				for _gh_stray in $_gh_strays; do
					$WP plugin activate "$_gh_stray" >/dev/null 2>&1 || true
				done
			fi
		else
			echo "    ✗ ${_gh_name}: el zip verificado no tiene la forma de un plugin; no se instala." >&2
		fi
	fi
	rm -f "$_gh_download" "$_gh_zip"
	rmdir "$_gh_dir" 2>/dev/null || true
	return "$_gh_rc"
}

# Carpetas (una por línea) con una copia del plugin que NO es la de su slug: las de
# instalaciones anteriores con sufijo aleatorio. Se reconocen por el fichero principal.
stray_plugin_copies() {
	_rs_slug="$1"
	_rs_main="$2"
	for _rs_file in "$PLUGINS_DIR"/*/"$_rs_main"; do
		[ -f "$_rs_file" ] || continue
		_rs_dir="$(basename "$(dirname "$_rs_file")")"
		[ "$_rs_dir" = "$_rs_slug" ] && continue
		case "$_rs_dir" in *[!A-Za-z0-9._-]*) continue ;; esac
		printf '%s\n' "$_rs_dir"
	done
}

# Instala un plugin de wp.org fijando la versión; si esa versión no existe,
# degrada a la última estable con aviso (reproducible por defecto, resiliente).
install_wporg_pinned() {
	_slug="$1"
	_version="$2"
	# --force: sobrescribe si la carpeta del plugin ya existe (el bind mount de
	# wp-content conserva los plugins aunque se resetee la BD). Hace el script
	# re-ejecutable sin el error "Destination folder already exists".
	if $WP plugin install "$_slug" --version="$_version" --activate --force 2>/dev/null; then
		echo "    ✓ ${_slug} v${_version} (fijada)"
	else
		echo "    ⚠️  ${_slug} v${_version} no disponible en wp.org; instalando la última estable."
		$WP plugin install "$_slug" --activate --force
	fi
}

echo "==> Esperando a que la base de datos acepte conexiones..."
until $WP db check >/dev/null 2>&1; do
	if $WP db query "SELECT 1;" >/dev/null 2>&1; then
		break
	fi
	echo "    ...db no disponible todavía, reintentando en 3s"
	sleep 3
done

# ----------------------------------------------------------------------------
# 0b) `uploads/` tiene que admitir escritura de www-data
#     En producción `backend/wp-content` es un bind mount del host: con la carpeta del
#     usuario que clonó, www-data no puede crear `uploads/AAAA/MM` y NINGUNA subida de
#     imágenes funciona. Este script corre como www-data (33:33), igual que WordPress, así
#     que lo prueba de verdad. Fuera del contenedor (sin wp-content) no se comprueba.
# ----------------------------------------------------------------------------
UPLOADS_DIR="${HWE_UPLOADS_DIR:-/var/www/html/wp-content/uploads}"
if [ -d "$(dirname "$UPLOADS_DIR")" ]; then
	mkdir -p "$UPLOADS_DIR" 2>/dev/null || true
	_probe="$UPLOADS_DIR/.hwe-write-probe.$$"
	if ! ( : > "$_probe" ) 2>/dev/null; then
		echo "ERROR: WordPress (www-data, uid 33) no puede escribir en ${UPLOADS_DIR}:" >&2
		echo "       ninguna subida de imágenes funcionaría. En el host, desde la raíz del proyecto:" >&2
		echo "         sudo mkdir -p backend/wp-content/uploads && sudo chown -R 33:33 backend/wp-content/uploads" >&2
		echo "       y vuelve a ejecutar este script." >&2
		exit 1
	fi
	rm -f "$_probe"
fi

# ----------------------------------------------------------------------------
# 1) Instalar el core de WordPress (idempotente)
# ----------------------------------------------------------------------------
if $WP core is-installed >/dev/null 2>&1; then
	echo "==> WordPress ya está instalado. Omitiendo instalación del core."
else
	# Sin contraseña NO se instala: caer en un valor por defecto ('admin') dejaría el
	# usuario administrador con una credencial pública y predecible (junto a
	# WP_ADMIN_USER=admin por defecto), y wp-login.php es el único login humano.
	if [ -z "${WP_ADMIN_PASSWORD:-}" ]; then
		echo "ERROR: WP_ADMIN_PASSWORD no está definida. Este script no cae en un valor" >&2
		echo "       por defecto ('admin') para no crear el usuario administrador con una" >&2
		echo "       contraseña débil y predecible. Defínela (docker-compose.yml en" >&2
		echo "       desarrollo, .env.prod en producción) y vuelve a ejecutarlo." >&2
		exit 1
	fi
	echo "==> Instalando WordPress core..."
	$WP core install \
		--url="${WP_URL:-http://localhost:8080}" \
		--title="${WP_TITLE:-HWE-Orbit}" \
		--admin_user="${WP_ADMIN_USER:-admin}" \
		--admin_password="${WP_ADMIN_PASSWORD}" \
		--admin_email="${WP_ADMIN_EMAIL:-admin@example.com}" \
		--skip-email
	# Contenido de ejemplo del core: «Hola, mundo» (entrada 1) y la «Página de ejemplo»
	# (página 2). Publicados, el blog los mostraba y el sitemap anunciaba la entrada. Solo
	# en una instalación NUEVA (en una tabla vacía son siempre los ids 1 y 2): re-ejecutar
	# el script sobre un sitio con contenido no borra nada.
	echo "==> Borrando el contenido de ejemplo de WordPress..."
	$WP post delete 1 2 --force 2>/dev/null || echo "    (aviso) no se pudo borrar el contenido de ejemplo (entrada 1 y página 2)."
fi

# ----------------------------------------------------------------------------
# 2) Permalinks "pretty" — WPGraphQL requiere estructura distinta de la simple
# ----------------------------------------------------------------------------
echo "==> Configurando permalinks..."
$WP rewrite structure '/%postname%/' --hard
$WP rewrite flush --hard

# ----------------------------------------------------------------------------
# 2b) Habilitar el registro de usuarios (necesario para registerUser de GraphQL)
#     El formulario nativo de wp-login.php queda cerrado igualmente:
#     mu-plugins/hwe-native-registration.php.
# ----------------------------------------------------------------------------
echo "==> Habilitando el registro de usuarios (rol por defecto: subscriber)..."
$WP option update users_can_register 1
$WP option update default_role subscriber

# ----------------------------------------------------------------------------
# 3) Plugins necesarios para el ecosistema headless
#    ⚠️  Todas las versiones están FIJADAS a releases concretos para evitar
#        riesgos de cadena de suministro (issue C.1 del plan de auditoría).
#        Las descargas desde GitHub verifican checksum SHA256 cuando está
#        disponible.
# ----------------------------------------------------------------------------
echo "==> Instalando WPGraphQL v${WPGRAPHQL_VERSION} (desde WordPress.org)..."
install_wporg_pinned wp-graphql "$WPGRAPHQL_VERSION"

# --- WPGraphQL JWT Authentication — v0.7.2 (release fijado) ---
# Nota: el directorio de plugins arranca siempre limpio (volumen Docker),
# no es necesario limpiar legacy jwt-auth/.
echo "==> Instalando WPGraphQL JWT Authentication v0.7.2 (desde GitHub)..."
JWT_URL="https://github.com/wp-graphql/wp-graphql-jwt-authentication/releases/download/v0.7.2/wp-graphql-jwt-authentication.zip"
# IMPRESCINDIBLE (toda la autenticación): sin la descarga verificada se ABORTA, no se
# instala nada sin verificar.
install_github_zip_verified wp-graphql-jwt-authentication "$JWT_URL" "$JWT_AUTH_SHA256" || {
	echo "ERROR: no se pudo instalar WPGraphQL JWT Authentication con checksum verificado." >&2
	echo "       Sin él no hay autenticación. Revisa el hash (JWT_AUTH_SHA256) y la red." >&2
	exit 1
}

# --- WPGraphQL CORS — v2.1.1 (release fijado, no tiene .zip en assets) ---
echo "==> Instalando WPGraphQL CORS v2.1.1 (desde GitHub)..."
# OPCIONAL: el mu-plugin headless-config.php ya cubre CORS. Antes se instalaba sin
# verificar nada; ahora, con el hash fijado, y si no coincide se omite.
install_github_zip_verified wp-graphql-cors \
	"https://github.com/funkhaus/wp-graphql-cors/zipball/2.1.1" "$WPGRAPHQL_CORS_SHA256" \
	|| echo "    (aviso) wp-graphql-cors opcional no instalado; el mu-plugin ya cubre CORS."

# --- WooCommerce — desde wp.org (versión fijada; ver COMPATIBILITY.md) ---
echo "==> Instalando WooCommerce v${WOOCOMMERCE_VERSION} (catálogo, carrito, pedidos)..."
install_wporg_pinned woocommerce "$WOOCOMMERCE_VERSION"
$WP option update woocommerce_onboarding_profile '{"skipped":true}' --format=json 2>/dev/null || true
$WP option update woocommerce_default_country "ES" 2>/dev/null || true
$WP option update woocommerce_currency "EUR" 2>/dev/null || true

# --- WPGraphQL WooCommerce (WooGraphQL) — release fijado (no está en wp.org: va por GitHub con SHA-256) ---
echo "==> Instalando WPGraphQL WooCommerce (WooGraphQL) v${WOOGRAPHQL_WPORG_VERSION}..."
# Primero intentamos instalarlo desde wp.org con la versión fijada
$WP plugin install wp-graphql-woocommerce --version="$WOOGRAPHQL_WPORG_VERSION" --activate --force 2>/dev/null && \
	echo "    (WooGraphQL v${WOOGRAPHQL_WPORG_VERSION} instalado desde wp.org)" || {
	echo "    (WooGraphQL v${WOOGRAPHQL_WPORG_VERSION} no disponible en wp.org; descargando release fijado v${WOOGRAPHQL_WPORG_VERSION} de GitHub)..."
	WOO_URL="https://github.com/wp-graphql/wp-graphql-woocommerce/releases/download/v${WOOGRAPHQL_WPORG_VERSION}/wp-graphql-woocommerce.zip"
	install_github_zip_verified wp-graphql-woocommerce "$WOO_URL" "$WOOGRAPHQL_SHA256"
} || echo "    (aviso) WooGraphQL no instalado; instálalo manualmente."

# --- HWE Banners: plugin propio del framework (ya presente en wp-content/plugins) ---
# No se activa aquí: lo hace `wp hwe setup` (paso 8) según la clave `modules` de
# instance.config.json. Sin config de instancia se activa por defecto para conservar el
# comportamiento anterior (equivale a `modules: ["banners"]`).
if [ -f /scripts/instance.config.json ]; then
	echo "    (módulos: los activa 'wp hwe setup' desde la clave modules del JSON)"
else
	echo "==> Activando HWE Banners (sin instance.config.json: por defecto)..."
	$WP plugin activate hwe-banners 2>/dev/null || echo "    (aviso) hwe-banners no encontrado; ¿falta el directorio del plugin?"
fi

# ----------------------------------------------------------------------------
# 4) Redis Object Cache (acelera el acceso a la BD de WordPress)
# ----------------------------------------------------------------------------
echo "==> Instalando Redis Object Cache v${REDISCACHE_VERSION}..."
install_wporg_pinned redis-cache "$REDISCACHE_VERSION"
$WP redis enable 2>/dev/null || echo "    (aviso) Redis Object Cache: enable diferido hasta que Redis esté disponible."

# ----------------------------------------------------------------------------
# 5) Limpieza de plugins/themes de ejemplo
# ----------------------------------------------------------------------------
echo "==> Limpiando plugins y temas de ejemplo..."
$WP plugin delete akismet hello 2>/dev/null || true
# WordPress headless: el tema no renderiza nada público (el frontend es
# Next.js), así que no se conserva ningún tema de wordpress.org. Se activa
# el tema propio del framework (backend/wp-content/themes/hwe-headless-base,
# ver docs/CREATE_INSTANCE.md) y se borran TODOS los temas bundled del core
# (Twenty Twenty-*, el set exacto varía según la versión de la imagen WP).
echo "==> Activando el tema base del framework (hwe-headless-base)..."
$WP theme activate hwe-headless-base
for t in twentytwentysix twentytwentyfive twentytwentyfour twentytwentythree twentytwentytwo twentytwentyone; do
	$WP theme delete "$t" 2>/dev/null || true
done

# ── Menú de navegación por defecto ─────────────────────────────────────────
# Gestionable después desde wp-admin → Apariencia → Menús. Los items son
# "enlaces personalizados" con rutas RELATIVAS del frontend (contrato en
# docs/FRONTEND_CONNECT.md §A.6).
if ! $WP menu list --fields=slug --format=csv 2>/dev/null | grep -q "^principal$"; then
	echo "==> Creando menú de navegación por defecto (Principal)..."
	$WP menu create "Principal" 2>/dev/null || true
	$WP menu item add-custom principal "Inicio" "/" 2>/dev/null || true
	$WP menu item add-custom principal "Tienda" "/products" 2>/dev/null || true
	$WP menu item add-custom principal "Blog" "/blog" 2>/dev/null || true
	$WP menu item add-custom principal "Sobre nosotros" "/about" 2>/dev/null || true
	$WP menu location assign principal primary 2>/dev/null || true
fi

# ----------------------------------------------------------------------------
# 6) Webhooks de WooCommerce (pedidos y catálogo; idempotente)
#     Se crean apuntando al BFF para futuras integraciones (notificaciones,
#     sincronización de inventario, etc.).
# ----------------------------------------------------------------------------
if [ -n "${WC_WEBHOOK_SECRET:-}" ]; then
	echo "==> Creando webhooks de WooCommerce..."
	# Servidor a servidor: WooCommerce entrega los webhooks desde este contenedor, donde
	# `localhost` es el propio wpcli. La interna apunta al servicio `frontend`; la pública
	# solo sirve como respaldo (la misma precedencia que HWE\ControlCenter\FrontendUrl::internal()).
	FRONTEND_URL="${HEADLESS_FRONTEND_INTERNAL_URL:-${HEADLESS_FRONTEND_URL:-http://frontend:3000}}"

	# Volver a ejecutar setup.sh no duplica webhooks: se omite el que ya existe con el
	# mismo tema y destino (si no, cada entrega llegaría dos veces).
	EXISTING_WEBHOOKS="$($WP wc webhook list --user="${WP_ADMIN_USER:-admin}" \
		--fields=topic,delivery_url --format=csv 2>/dev/null || true)"
	webhook_exists() {
		printf '%s\n' "$EXISTING_WEBHOOKS" | grep -Fqx "$1,$2"
	}
	# create_webhook <nombre> <tema> <url>
	create_webhook() {
		if webhook_exists "$2" "$3"; then
			echo "    Webhook $2 → $3 ya existe; se omite."
			return 0
		fi
		$WP wc webhook create \
			--user="${WP_ADMIN_USER:-admin}" \
			--name="$1" \
			--topic="$2" \
			--delivery_url="$3" \
			--secret="${WC_WEBHOOK_SECRET}" \
			--status="active" \
			--porcelain 2>/dev/null || echo "    (aviso) no se pudo crear webhook $2."
	}

	create_webhook "Pedido creado → BFF" "order.created" \
		"${FRONTEND_URL}/api/webhooks/woocommerce/order-created"
	create_webhook "Pedido actualizado → BFF" "order.updated" \
		"${FRONTEND_URL}/api/webhooks/woocommerce/order-updated"

	# Webhooks del catálogo (revalidateTag "products"): alta, edición y baja. Sin `created`
	# y `deleted`, un producto nuevo o borrado no se reflejaba hasta la siguiente edición.
	for _topic in created updated deleted; do
		create_webhook "Revalidar catálogo (product.${_topic}) → BFF" "product.${_topic}" \
			"${FRONTEND_URL}/api/revalidate"
	done
else
	echo "==> WC_WEBHOOK_SECRET no definido. Omitiendo creación de webhooks."
	echo "    (Los webhooks pueden crearse manualmente desde WooCommerce > Ajustes > Webhooks)"
fi

# ----------------------------------------------------------------------------
# 6b) Configuración de impuestos y envío
# ----------------------------------------------------------------------------
echo "==> Configurando impuestos y envío..."
# Impuestos: precios con IVA incluido (estilo europeo)
$WP option update woocommerce_calc_taxes "yes" 2>/dev/null || true
$WP option update woocommerce_prices_include_tax "yes" 2>/dev/null || true
$WP option update woocommerce_tax_based_on "shipping" 2>/dev/null || true
$WP option update woocommerce_default_customer_address "base" 2>/dev/null || true

echo "==> Configurando zona de envío y método de tarifa plana..."
ZONE_ID=$($WP wc shipping_zone create \
	--user="${WP_ADMIN_USER:-admin}" \
	--name="España peninsular" \
	--porcelain 2>/dev/null || echo "")

if [ -n "$ZONE_ID" ] && [ "$ZONE_ID" -gt 0 ] 2>/dev/null; then
	# Add zone location (Spain)
	$WP wc shipping_zone_location save "$ZONE_ID" \
		--user="${WP_ADMIN_USER:-admin}" \
		'[{"code":"ES","type":"country"}]' 2>/dev/null || true

	# Add flat rate method
	$WP wc shipping_zone_method create "$ZONE_ID" \
		--user="${WP_ADMIN_USER:-admin}" \
		--method_id="flat_rate" \
		--enabled=true \
		--porcelain 2>/dev/null && \
		echo "    ✓ Método de envío tarifa plana añadido a zona $ZONE_ID" || \
		echo "    (aviso) No se pudo añadir el método de envío. Configúralo manualmente en WooCommerce."
else
	echo "    (aviso) No se pudo crear la zona de envío. Configúrala manualmente."
fi

# ----------------------------------------------------------------------------
# 7) Contenido de ejemplo — DESHABILITADO
# ----------------------------------------------------------------------------
# El setup deja WordPress LIMPIO: solo plugins instalados/activados y la
# configuración headless. NO se crean posts, categorías ni productos de ejemplo.
#
# ¿Quieres datos demo para probar el frontend? Ejecútalos bajo demanda:
#   docker compose run --rm --entrypoint /bin/sh wpcli /scripts/seed-demo.sh
echo "==> WordPress limpio (sin contenido de ejemplo). Demo opcional: seed-demo.sh"

# ----------------------------------------------------------------------------
# 8) Configuración de instancia (HWE Control Center)
#    Seedea marca/diseño/redes/legal/ecommerce/SEO desde un único JSON en vez
#    de rellenar el formulario de wp-admin a mano. Ver
#    backend/scripts/instance.config.example.json y docs/CREATE_INSTANCE.md.
# ----------------------------------------------------------------------------
echo "==> Aplicando configuración de instancia (HWE Control Center)..."
if [ -f /scripts/instance.config.json ]; then
	$WP hwe setup /scripts/instance.config.json
else
	echo "    (sin /scripts/instance.config.json — se omite; configura la marca manualmente en wp-admin → HWE Config,"
	echo "     o copia backend/scripts/instance.config.example.json a backend/scripts/instance.config.json y reejecuta)"
fi

echo ""
echo "============================================================"
echo "  ✔ WordPress Headless + WooCommerce listo."
echo "  Panel:    ${WP_URL:-http://localhost:8080}/wp-admin"
echo "  GraphQL:  ${WP_URL:-http://localhost:8080}/graphql"
echo "  Store API:${WP_URL:-http://localhost:8080}/wp-json/wc/store/v1/cart"
echo "  Usuario:  ${WP_ADMIN_USER:-admin}"
echo ""
echo "  SIGUIENTE PASO (claves WooCommerce para el BFF):"
echo "    docker compose run --rm --entrypoint /bin/sh wpcli /scripts/generate-woo-keys.sh"
echo "    -> copia WC_CONSUMER_KEY / WC_CONSUMER_SECRET en tu .env y reinicia el frontend."
echo "============================================================"
