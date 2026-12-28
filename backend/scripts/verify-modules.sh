#!/bin/sh
# ============================================================================
#  verify-modules.sh — Verifica los módulos opcionales del framework: que cada uno esté
#  completo en el repo (entrada, README, MANUAL, montado en la pila) y, contra la pila
#  Docker LOCAL, que encenderlo y apagarlo hace lo que promete el contrato de módulo.
#
#  Secciones:
#    static       sin pila: el catálogo de PHP y el de TS coinciden, y cada plugin de módulo tiene
#                 su archivo de entrada, README.md y MANUAL.md y está montado en los tres servicios
#                 de WordPress de `docker-compose.yml` (sin el montaje no se puede activar).
#    toggle       con la pila: por cada módulo, apagado → `config.modules[<id>]` es false y sus
#                 rutas REST responden 404; encendido → es true y responden algo distinto de 404.
#                 Deja cada módulo como estaba (también si se interrumpe). `loyalty` añade:
#                 tablas propias, rutas internas con el secreto interno y la extensión
#                 `hwe-loyalty` de la Store API, con «Puntos»/«Referidos» encendidos de forma
#                 temporal y restaurados al salir. `memberships` añade: sus cinco tablas, las
#                 rutas internas con y sin el secreto, la extensión `hwe-memberships` de la
#                 Store API y un producto de prueba bloqueado por nivel que se recorta en
#                 GraphQL y en la Store API y se borra al salir (también su nivel).
#                 `abandoned-carts` añade: sus dos tablas, con la columna de tienda.
#    i18n         con la pila: una traducción a un segundo idioma guardada en la meta de un
#                 producto llega por `Product.translation(locale)`, y un idioma no declarado no.
#    country      con la pila: el paquete del país de la tienda está en `/hwe/v1/geo`.
#    integration  con la pila: activa `external-integration`, ejecuta `verify-integration.sh all`
#                 y deja el módulo como estaba. Necesita `HWE_INTEGRATION_ALLOWED_IPS` con la IP
#                 de pruebas EN LA PILA y en el entorno de este script:
#                   export HWE_INTEGRATION_ALLOWED_IPS=198.51.100.7
#                   docker compose up -d --no-deps wordpress wp-cron
#                   sh backend/scripts/verify-modules.sh integration
#    all          (por defecto) todo lo anterior.
#
#  WP-CLI nunca recrea servicios. Primero ejecuta dentro de un contenedor que ya está en marcha
#  y tiene `wp` (los servicios `wp-cron`, `wpcli` o `wordpress` de ESTE proyecto de Compose, o
#  los nombres con prefijo): `docker exec <contenedor> wp --allow-root`. Si no hay ninguno, el
#  respaldo es un `docker compose run` del servicio `wpcli` con `--project-name` del proyecto de
#  este repo y con el `.env` del repo cargado como datos (`lib/load-env.sh`): así no se arranca
#  ni se recrea `wordpress` con otro entorno. Además el respaldo lleva `--no-deps`, que impide a
#  compose recrear `db` o `wordpress` incluso si el `.env` no existe (el fallo que aparecía al
#  ejecutar desde un worktree sin `.env`). Con los contenedores en marcha, `cli()` no llama a
#  compose más que para resolver el contenedor (`compose ps -q`, que no arranca nada).
#
#  **Varias pilas en la misma máquina:** el contenedor se resuelve con
#  `lib/compose-containers.sh` (anulación por `HWE_WP_CONTAINER`/`HWE_CLI_CONTAINER`, servicio
#  de Compose y, si no, `${HWE_CONTAINER_PREFIX:-hwe}_<servicio>`). Si el contenedor resuelto
#  pertenece a otro proyecto de Compose, el script ABORTA (código 2) en vez de activar o
#  desactivar módulos en la pila de otra instancia.
#
#  Uso (raíz del repo, con `docker compose up -d` y el servicio `wordpress` healthy):
#    sh backend/scripts/verify-modules.sh [static|toggle|i18n|country|integration|all] [--strict]
#    DEBUG=1 sh backend/scripts/verify-modules.sh toggle   # ver los errores de wp-cli
#
#  Lo que no se puede comprobar con la pila de WordPress sola (que el BFF devuelva 404 con el
#  módulo apagado, y que la UI no se pinte) lo cubren los tests del BFF y los e2e por módulo.
#
#  Lo que no se puede verificar aquí se OMITE y se dice; con --strict, omitir cuenta como fallo
#  (úsalo en la aceptación). Salida: 0 todo bien · N = comprobaciones fallidas · 2 sección
#  desconocida o la pila no responde.
# ============================================================================
set -u
HERE="$(cd "$(dirname "$0")" && pwd)" || exit 1
cd "$HERE/../.." || exit 1

# Resolución de contenedores de la pila de ESTE repo (`lib/compose-containers.sh`): por
# servicio de Compose, con anulación por variable y abortando si el contenedor es de otra pila.
# shellcheck source=lib/compose-containers.sh
. "$HERE/lib/compose-containers.sh"
# Firma interna (la del BFF): lib/internal-sign.sh.
# shellcheck source=lib/internal-sign.sh
. "$HERE/lib/internal-sign.sh"

# `.env` del repo como DATOS (nunca se ejecuta). Solo afecta al `compose run` de respaldo: con
# un contenedor en marcha no se usa. Si no hay archivo, `hwe_load_env` no hace nada.
if [ -f "$HERE/lib/load-env.sh" ]; then
  # shellcheck source=lib/load-env.sh
  . "$HERE/lib/load-env.sh"
  hwe_load_env "${HWE_ENV_FILE:-.env}"
fi

SECTION="all"
STRICT=0
for arg in "$@"; do
  case "$arg" in
    --strict) STRICT=1 ;;
    -h | --help)
      sed -n '2,/^# =====/p' "$0" | sed 's/^# \{0,1\}//' | sed '$d'
      exit 0
      ;;
    *) SECTION="$arg" ;;
  esac
done

FAILS=0
SKIPS=0
SECRET=""
# Estado inicial de cada plugin tocado, «id=active|inactive», para restaurarlo al salir.
TOUCHED=""
FIXTURE_PRODUCT=""
# Fixtures de `memberships`: un nivel publicado y un producto bloqueado por ese nivel.
MEMBERSHIP_FIXTURE_LEVEL=""
MEMBERSHIP_FIXTURE_PRODUCT=""
MEMBERSHIP_FIXTURE_RANK=""
# Marca de que se guardó la config del módulo `loyalty` para restaurarla al salir.
LOYALTY_CONFIG_SAVED=0

MODULES_PHP="backend/wp-content/mu-plugins/hwe-control-center/Modules.php"
MODULES_TS="frontend/src/lib/config/modules.ts"
COMPOSE="docker-compose.yml"
PLUGINS="backend/wp-content/plugins"

# Contenedor ya en marcha que ejecutará WP-CLI. Se resuelve una sola vez por ejecución.
CLI_CONTAINER=""
CLI_CONTAINER_RESOLVED=0
# Contenedor de WordPress (servicio `wordpress`) resuelto para esta ejecución.
WP_CONTAINER=""
# Proyecto de compose de la pila en marcha; solo lo usa el respaldo.
COMPOSE_PROJECT=""
COMPOSE_PROJECT_RESOLVED=0

# Contenedor de WordPress de ESTE repo (servicio `wordpress`), resuelto por `require_stack`.
# La resolución se hace en la shell principal: dentro de una sustitución de comandos un `exit`
# solo saldría de la subshell.
wp_container() {
  printf '%s' "$WP_CONTAINER"
}

# La pila de WordPress responde y es la de ESTE proyecto de Compose.
require_stack() {
  if [ -z "$WP_CONTAINER" ]; then
    WP_CONTAINER="$(hwe_resolve_container wordpress "${HWE_WP_CONTAINER:-}" HWE_WP_CONTAINER)"
    case "$?" in
      0) ;;
      2) exit 2 ;;
      *)
        echo "La pila no responde: arranca con \`docker compose up -d\` (servicio wordpress de este repo)."
        exit 2
        ;;
    esac
  fi
  if ! docker exec "$WP_CONTAINER" true >/dev/null 2>&1; then
    echo "La pila no responde: arranca con \`docker compose up -d\` (contenedor $WP_CONTAINER del servicio wordpress)."
    exit 2
  fi
  # Resuelve también el contenedor de WP-CLI aquí, en la shell principal: `cli()` se invoca a
  # menudo dentro de una sustitución de comandos, donde un `exit` solo saldría de la subshell y
  # el aborto por «otra pila» se perdería.
  cli_container || true
}

# ¿Hay un contenedor en marcha con `wp`? `wp_cron` es el normal (imagen de WP-CLI); `wpcli`
# puede existir si otra verificación está en curso; `wordpress` se acepta solo si su imagen
# trae WP-CLI. No se arranca nada: se prueban los servicios del proyecto actual y, después,
# los nombres con prefijo. Un contenedor de OTRA pila aborta la ejecución.
cli_container() {
  if [ "$CLI_CONTAINER_RESOLVED" = 1 ]; then
    [ -n "$CLI_CONTAINER" ]
    return
  fi
  CLI_CONTAINER_RESOLVED=1

  if [ -n "${HWE_CLI_CONTAINER:-}" ]; then
    CLI_CONTAINER="$(hwe_resolve_container wp-cron "$HWE_CLI_CONTAINER" HWE_CLI_CONTAINER)"
    case "$?" in
      0) return 0 ;;
      2) exit 2 ;;
      *)
        echo "hwe: HWE_CLI_CONTAINER apunta a un contenedor que no existe." >&2
        exit 2
        ;;
    esac
  fi

  for _hwe_service in wp-cron wpcli wordpress; do
    _hwe_candidate="$(hwe_resolve_container "$_hwe_service")"
    _hwe_status=$?
    [ "$_hwe_status" = 2 ] && exit 2
    [ "$_hwe_status" = 0 ] || continue
    if docker exec "$_hwe_candidate" sh -c 'command -v wp >/dev/null 2>&1' >/dev/null 2>&1; then
      CLI_CONTAINER="$_hwe_candidate"
      return 0
    fi
  done
  return 1
}

# Proyecto de compose de este repo: `COMPOSE_PROJECT_NAME` o el nombre de la carpeta. Lo usa el
# respaldo de `compose run`, para no crear un proyecto nuevo con volúmenes y red propios.
compose_project() {
  if [ "$COMPOSE_PROJECT_RESOLVED" = 1 ]; then
    [ -n "$COMPOSE_PROJECT" ]
    return
  fi
  COMPOSE_PROJECT_RESOLVED=1
  COMPOSE_PROJECT="$(hwe_compose_project)"
  case "$COMPOSE_PROJECT" in
    '' | *[!A-Za-z0-9_.-]*) COMPOSE_PROJECT="" ;;
  esac
  [ -n "$COMPOSE_PROJECT" ]
}

# WP-CLI SEGURO: dentro de un contenedor en marcha y, solo si no hay ninguno, `compose run` con
# `--no-deps` (nunca crea ni recrea `db`/`wordpress`) y el proyecto de la pila.
cli() {
  if cli_container; then
    docker exec "$CLI_CONTAINER" wp --allow-root --path=/var/www/html "$@"
    return
  fi

  compose_project >/dev/null 2>&1 || true
  if [ "${DEBUG:-}" = "1" ]; then
    if [ -n "$COMPOSE_PROJECT" ]; then
      docker compose --project-name "$COMPOSE_PROJECT" --profile cli run --rm --no-deps -T --entrypoint wp wpcli --path=/var/www/html "$@"
    else
      docker compose --profile cli run --rm --no-deps -T --entrypoint wp wpcli --path=/var/www/html "$@"
    fi
  else
    if [ -n "$COMPOSE_PROJECT" ]; then
      docker compose --project-name "$COMPOSE_PROJECT" --profile cli run --rm --no-deps -T --entrypoint wp wpcli --path=/var/www/html "$@" 2>/dev/null
    else
      docker compose --profile cli run --rm --no-deps -T --entrypoint wp wpcli --path=/var/www/html "$@" 2>/dev/null
    fi
  fi
}

ok() { echo "  ok     $1"; }
fail() {
  echo "  FALLA  $1"
  [ -n "${2:-}" ] && echo "         $2"
  FAILS=$((FAILS + 1))
}
skip() {
  echo "  omite  $1"
  SKIPS=$((SKIPS + 1))
}

check() { # nombre, salida, patrón que DEBE aparecer (grep -E)
  if printf '%s' "$2" | grep -qE "$3"; then
    ok "$1"
  else
    fail "$1" "salida: $(printf '%s' "$2" | head -c 300)"
  fi
}

# Ids del catálogo de PHP (`Modules::CORE_IDS`), en orden.
php_ids() {
  sed -n "/CORE_IDS = \[/,/\];/p" "$MODULES_PHP" | sed -n "s/^ *'\([a-z0-9-]*\)',\{0,1\} *$/\1/p"
}

# Ids del catálogo de TS (`MODULE_IDS`), en orden.
ts_ids() {
  sed -n '/MODULE_IDS/,/\];/p' "$MODULES_TS" | sed -n 's/^ *"\([a-z0-9-]*\)",\{0,1\} *$/\1/p'
}

setup_secret() {
  [ -n "$SECRET" ] && return 0
  # `WORDPRESS_CONFIG_EXTRA` del contenedor `wordpress` define el secreto; el contenedor de
  # WP-CLI no lo tiene. Si la pila lo define en wp-config.php, se lee con WP-CLI.
  SECRET="$(docker exec "$(wp_container)" printenv WORDPRESS_CONFIG_EXTRA 2>/dev/null \
    | sed -n "s/.*'HWE_REVALIDATION_SECRET', '\([^']*\)'.*/\1/p" | head -n1)"
  [ -n "$SECRET" ] || SECRET="$(cli eval 'echo defined("HWE_REVALIDATION_SECRET") ? HWE_REVALIDATION_SECRET : "";')"
}

# bff_curl <método> <ruta> <cuerpo> [args de curl…] — curl dentro del contenedor de WordPress
# (sin proxy) firmado como el BFF (`lib/internal-sign.sh`, firma con hora; el secreto no viaja).
# Sin secreto u openssl sale sin firma, y WordPress responde 404 (la comprobación falla).
bff_curl() {
  _bm=$1 _bp=$2 _bb=$3
  shift 3
  if hwe_sign "$_bm" "$_bp" "$_bb" "$SECRET"; then
    set -- -H "X-HWE-Timestamp: $HWE_SIGN_TS" -H "X-HWE-Content-SHA256: $HWE_SIGN_SHA" \
      -H "X-HWE-Nonce: $HWE_SIGN_NONCE" -H "X-HWE-Internal-Signature: $HWE_SIGN_SIG" "$@"
  fi
  if [ -n "$_bb" ]; then set -- --data-binary "$_bb" "$@"; fi
  docker exec "$(wp_container)" curl -s -X "$_bm" "http://localhost$_bp" "$@"
}

# wp_get <ruta> — código HTTP de un GET firmado como el BFF. Una ruta no registrada responde 404
# SIEMPRE, también si solo admite POST; por eso el «encendido» solo se sondea en las rutas que
# admiten GET (no tienen efectos).
wp_get() {
  bff_curl GET "$1" "" -o /dev/null -w '%{http_code}'
}

# wp_get_body <ruta> — cuerpo de un GET firmado como el BFF.
wp_get_body() {
  bff_curl GET "$1" ""
}

bff() { # <json> — POST a /graphql como el BFF
  bff_curl POST /graphql "$1" -H 'Content-Type: application/json'
}

plugin_present() { docker exec "$(wp_container)" test -f "/var/www/html/wp-content/plugins/hwe-$1/hwe-$1.php"; }

# ¿Lo lleva la instancia? (`modules` aplicado por `wp hwe setup`; sin elección, todos). Solo
# un «no» explícito lo omite: un WordPress sin `Modules::isSelected` se sigue verificando.
module_selected() {
  [ "$(cli eval "echo \\HWE\\ControlCenter\\Modules::isSelected('$1') ? 'si' : 'no';" 2>/dev/null | tr -d '[:space:]' | tail -c 2)" != no ]
}

plugin_state() { # <id> → active | inactive
  if cli plugin is-active "hwe-$1" >/dev/null 2>&1; then echo active; else echo inactive; fi
}

# Anota el estado inicial (una sola vez) para restaurarlo al salir.
remember() {
  case "$TOUCHED" in
    *" $1="*) return 0 ;;
  esac
  TOUCHED="$TOUCHED $1=$(plugin_state "$1")"
}

set_module() { # <id> on|off
  if [ "$2" = on ]; then
    cli plugin activate "hwe-$1" >/dev/null 2>&1
  else
    cli plugin deactivate "hwe-$1" >/dev/null 2>&1
  fi
}

# ── loyalty: ajustes temporales ─────────────────────────────────────────────
# Las rutas internas y el canje solo existen con «Puntos»/«Referidos» encendidos, y los
# defaults del módulo nacen apagados. Se guarda la config en una opción aparte y se restaura
# al salir (también si el script se interrumpe): la verificación no puede dejar la tienda
# repartiendo puntos ni cambiar los ajustes de la instancia.
loyalty_config_save() {
  [ "$LOYALTY_CONFIG_SAVED" = 1 ] && return 0
  if cli eval 'update_option("hwe_verify_loyalty_config_backup", array("exists" => null !== get_option("hwe_config", null), "config" => get_option("hwe_config", array())), false);' >/dev/null 2>&1; then
    LOYALTY_CONFIG_SAVED=1
  fi
}

loyalty_config_enable() {
  # Sin copia de seguridad no se toca la config: un fallo a medias dejaría la tienda repartiendo
  # puntos con los ajustes cambiados.
  [ "$LOYALTY_CONFIG_SAVED" = 1 ] || return 1
  cli eval '$c = get_option("hwe_config", array()); if (!is_array($c)) { $c = array(); } $l = isset($c["loyalty"]) && is_array($c["loyalty"]) ? $c["loyalty"] : array(); $l["points_enabled"] = true; $l["referrals_enabled"] = true; $l["transfers_enabled"] = true; $c["loyalty"] = $l; update_option("hwe_config", $c, false);' >/dev/null 2>&1
}

loyalty_config_restore() {
  [ "$LOYALTY_CONFIG_SAVED" = 0 ] && return 0
  LOYALTY_CONFIG_SAVED=0
  cli eval '$b = get_option("hwe_verify_loyalty_config_backup", null); if (is_array($b)) { if (!empty($b["exists"])) { update_option("hwe_config", $b["config"], false); } else { delete_option("hwe_config"); } delete_option("hwe_verify_loyalty_config_backup"); }' >/dev/null 2>&1
}

# Comprobaciones propias de `loyalty`, con el plugin activo y sus interruptores encendidos:
# tablas del libro, rutas internas (con y sin el secreto) y la extensión de la Store API.
loyalty_checks() {
  tables="$(cli eval 'global $wpdb; $names = array("hwe_loyalty_ledger","hwe_loyalty_balances","hwe_loyalty_ledger_consumptions","hwe_loyalty_referrals"); $missing = array(); foreach ($names as $name) { $table = $wpdb->prefix . $name; if ($wpdb->get_var($wpdb->prepare("SHOW TABLES LIKE %s", $table)) !== $table) { $missing[] = $name; } } echo $missing ? "faltan:" . implode(",", $missing) : "todas";' 2>/dev/null | grep -aE '^(todas|faltan:)' | tail -n1)"
  check "loyalty activo: las tablas del libro y la red" "$tables" '^todas$'

  for route in summary transactions referrals; do
    code="$(wp_get "/wp-json/hwe/v1/loyalty/$route?user_id=1")"
    [ "$code" = 200 ] && ok "loyalty activo: /hwe/v1/loyalty/$route con el secreto → 200" \
      || fail "loyalty activo: /hwe/v1/loyalty/$route debía responder 200" "responde $code"
  done
  code="$(wp_get "/wp-json/hwe/v1/loyalty/validate-code?code=ABCDEFGH")"
  [ "$code" = 200 ] && ok "loyalty activo: /hwe/v1/loyalty/validate-code con el secreto → 200" \
    || fail "loyalty activo: /hwe/v1/loyalty/validate-code debía responder 200" "responde $code"

  # Sin el secreto, `hwe-bff-only` responde 404: no confirma que la ruta exista.
  code="$(docker exec "$(wp_container)" curl -s -o /dev/null -w '%{http_code}' \
    "http://localhost/wp-json/hwe/v1/loyalty/summary?user_id=1")"
  [ "$code" = 404 ] && ok "loyalty: las rutas internas se cierran sin el secreto (404)" \
    || fail "loyalty: una ruta interna respondió $code sin el secreto" "debía ser 404"

  cart="$(bff_curl GET /wp-json/wc/store/v1/cart "")"
  check "loyalty activo: la Store API publica extensions.hwe-loyalty" "$cart" '"hwe-loyalty"'
}

# ── abandoned-carts: comprobaciones propias ─────────────────────────────────
# Las tablas se crean en el primer `init` con el módulo activo: la propia llamada de WP-CLI.
abandoned_carts_tables_check() {
  tables="$(cli eval 'global $wpdb; $carts = $wpdb->prefix . "hwe_carts"; $items = $wpdb->prefix . "hwe_cart_items"; $missing = array(); foreach (array($carts, $items) as $table) { if ($wpdb->get_var($wpdb->prepare("SHOW TABLES LIKE %s", $table)) !== $table) { $missing[] = $table; } } if (!$missing && !$wpdb->get_var("SHOW COLUMNS FROM $carts LIKE \"scope\"")) { $missing[] = "scope"; } echo $missing ? "faltan:" . implode(",", $missing) : "todas";' 2>/dev/null | grep -aE '^(todas|faltan:)' | tail -n1)"
  check "abandoned-carts activo: sus 2 tablas existen" "$tables" '^todas$'
}

# ── memberships: comprobaciones propias ─────────────────────────────────────
# El módulo no necesita encender ningún interruptor para publicar la extensión de la Store API
# ni para registrar sus rutas internas. El carné (`card_enabled`) se deja como esté: sus rutas
# solo se sondean cuando está encendido y eso no forma parte de esta verificación.
memberships_tables_check() {
  tables="$(cli eval 'global $wpdb; $names = array("hwe_memberships_grants","hwe_memberships_members","hwe_memberships_events","hwe_memberships_card_tokens","hwe_memberships_batches"); $missing = array(); foreach ($names as $name) { $table = $wpdb->prefix . $name; if ($wpdb->get_var($wpdb->prepare("SHOW TABLES LIKE %s", $table)) !== $table) { $missing[] = $name; } } echo $missing ? "faltan:" . implode(",", $missing) : "todas";' 2>/dev/null | grep -aE '^(todas|faltan:)' | tail -n1)"
  check "memberships activo: las 5 tablas existen" "$tables" '^todas$'
}

# Rutas internas del contrato: siempre con el secreto interno, nunca desde el navegador.
memberships_routes_check() {
  for route in "levels" "me?user_id=1" "history?user_id=1" "prices?user_id=1&ids=1"; do
    code="$(wp_get "/wp-json/hwe/v1/memberships/$route")"
    [ "$code" = 200 ] && ok "memberships activo: /hwe/v1/memberships/$route con el secreto → 200" \
      || fail "memberships activo: /hwe/v1/memberships/$route debía responder 200" "responde $code"

    code="$(docker exec "$(wp_container)" curl -s -o /dev/null -w '%{http_code}' \
      "http://localhost/wp-json/hwe/v1/memberships/$route")"
    [ "$code" = 404 ] && ok "memberships: /hwe/v1/memberships/$route sin el secreto → 404" \
      || fail "memberships: /hwe/v1/memberships/$route respondió $code sin el secreto" "debía ser 404"
  done
}

# Fixture: un nivel publicado y un producto que lo exige. El rango se calcula por encima de los
# niveles existentes para no chocar con la configuración de la instancia; el producto es nuevo y
# se borra al salir. Cualquier fallo deja el fixture a medias, y `restore` limpia lo que exista.
memberships_fixture_create() {
  MEMBERSHIP_FIXTURE_RANK="$(cli eval 'if (!class_exists("HWE_Memberships_Levels")) { echo 1; return; } $max = 0; foreach (HWE_Memberships_Levels::all() as $level) { $max = max($max, (int) ($level["rank"] ?? 0)); } echo $max + 1;' 2>/dev/null | grep -a '^[0-9][0-9]*$' | tail -n1)"
  if [ -z "$MEMBERSHIP_FIXTURE_RANK" ]; then
    fail "memberships activo: no se pudo calcular el rango del nivel de prueba"
    return 1
  fi

  MEMBERSHIP_FIXTURE_LEVEL="$(cli eval "
    \$level = wp_insert_post(array(
      'post_type'   => 'hwe_membership_level',
      'post_status' => 'publish',
      'post_title'  => 'verify-memberships',
      'post_name'   => 'verify-memberships',
    ), true);
    if (is_wp_error(\$level) || !\$level) { echo 0; } else { update_post_meta(\$level, '_hwe_membership_rank', $MEMBERSHIP_FIXTURE_RANK); echo \$level; }
  " 2>/dev/null | grep -a '^[0-9][0-9]*$' | tail -n1)"
  if [ -z "$MEMBERSHIP_FIXTURE_LEVEL" ] || [ "$MEMBERSHIP_FIXTURE_LEVEL" = 0 ]; then
    fail "memberships activo: no se pudo crear el nivel de prueba"
    return 1
  fi

  MEMBERSHIP_FIXTURE_PRODUCT="$(cli eval "
    \$product = new WC_Product_Simple();
    \$product->set_name('verify-memberships');
    \$product->set_status('publish');
    \$product->set_regular_price('1');
    \$product->set_description('contenido-privado-de-verificacion');
    \$product->set_short_description('resumen-privado-de-verificacion');
    \$product->save();
    update_post_meta(\$product->get_id(), '_hwe_membership_min_rank', $MEMBERSHIP_FIXTURE_RANK);
    echo \$product->get_id();
  " 2>/dev/null | grep -a '^[0-9][0-9]*$' | tail -n1)"
  if [ -z "$MEMBERSHIP_FIXTURE_PRODUCT" ]; then
    fail "memberships activo: no se pudo crear el producto de prueba (¿WooCommerce activo?)"
    return 1
  fi

  echo "  (nivel de prueba #$MEMBERSHIP_FIXTURE_LEVEL rango $MEMBERSHIP_FIXTURE_RANK, producto #$MEMBERSHIP_FIXTURE_PRODUCT)"
}

memberships_fixture_check() {
  memberships_fixture_create || return 0

  q="{\"query\":\"{ product(id: \\\"$MEMBERSHIP_FIXTURE_PRODUCT\\\", idType: DATABASE_ID) { name ... on SimpleProduct { description shortDescription } hweMembership { locked requiredLevel { rank name slug } } } }\"}"
  out="$(bff "$q")"
  check "memberships activo: GraphQL oculta la descripción del producto bloqueado" "$out" '"description":null'
  check "memberships activo: GraphQL marca el producto como bloqueado" "$out" '"locked":true'
  check "memberships activo: GraphQL publica el nivel mínimo del requisito" "$out" "\"rank\":$MEMBERSHIP_FIXTURE_RANK"

  body="$(wp_get_body "/wp-json/wc/store/v1/products/$MEMBERSHIP_FIXTURE_PRODUCT")"
  if printf '%s' "$body" | grep -qE '"(short_)?description"'; then
    fail "memberships activo: la Store API no publica la descripción del producto bloqueado" "salida: $(printf '%s' "$body" | head -c 300)"
  else
    ok "memberships activo: la Store API no publica la descripción del producto bloqueado"
  fi
  check "memberships activo: la Store API marca el producto como bloqueado" "$body" '"locked":true'
  check "memberships activo: la Store API publica el nivel mínimo del requisito" "$body" "\"rank\":$MEMBERSHIP_FIXTURE_RANK"

  # La Store API también sirve el producto por slug.
  body="$(wp_get_body "/wp-json/wc/store/v1/products/verify-memberships")"
  if printf '%s' "$body" | grep -q 'contenido-privado-de-verificacion'; then
    fail "memberships activo: la Store API por slug no publica la descripción del producto bloqueado" "salida: $(printf '%s' "$body" | head -c 300)"
  else
    ok "memberships activo: la Store API por slug no publica la descripción del producto bloqueado"
  fi

  # WooCommerce registra el producto con `show_in_rest`: la REST de WordPress tampoco puede
  # devolver su contenido.
  body="$(wp_get_body "/wp-json/wp/v2/product/$MEMBERSHIP_FIXTURE_PRODUCT")"
  if printf '%s' "$body" | grep -qE 'contenido-privado-de-verificacion|resumen-privado-de-verificacion'; then
    fail "memberships activo: wp/v2/product no publica el contenido del producto bloqueado" "salida: $(printf '%s' "$body" | head -c 300)"
  else
    ok "memberships activo: wp/v2/product no publica el contenido del producto bloqueado"
  fi

  # La búsqueda no puede ser un oráculo del contenido: buscar una frase de la descripción no
  # encuentra el producto, ni por GraphQL ni por la REST de WordPress.
  q="{\"query\":\"{ products(where: { search: \\\"contenido-privado-de-verificacion\\\" }) { nodes { databaseId } } }\"}"
  out="$(bff "$q")"
  check "memberships activo: la búsqueda de GraphQL no compara contra la descripción bloqueada" "$out" '"nodes":\[\]'
  body="$(wp_get_body "/wp-json/wp/v2/product?search=contenido-privado-de-verificacion&_fields=id")"
  check "memberships activo: la búsqueda de wp/v2/product no compara contra la descripción bloqueada" "$body" '^\[\]$'
}

memberships_checks() {
  memberships_tables_check
  memberships_routes_check
  cart="$(wp_get_body "/wp-json/wc/store/v1/cart")"
  check "memberships activo: la Store API publica extensions.hwe-memberships" "$cart" '"hwe-memberships"'
  memberships_fixture_check
}

# Con el módulo apagado no queda ninguna ruta interna registrada. El genérico de `toggle` ya
# comprueba que las rutas que había con el módulo encendido responden 404.
memberships_off_checks() {
  if routes | cut -f1 | grep -q '^/hwe/v1/memberships/'; then
    fail "memberships apagado: las rutas internas no están registradas" "siguen registradas"
  else
    ok "memberships apagado: las rutas internas no están registradas"
  fi
}

restore() {
  loyalty_config_restore
  for entry in $TOUCHED; do
    id="${entry%%=*}"
    state="${entry#*=}"
    if [ "$state" = active ]; then set_module "$id" on; else set_module "$id" off; fi
  done
  TOUCHED=""
  if [ -n "$MEMBERSHIP_FIXTURE_PRODUCT" ]; then
    cli eval "wp_delete_post($MEMBERSHIP_FIXTURE_PRODUCT, true);" >/dev/null 2>&1
    MEMBERSHIP_FIXTURE_PRODUCT=""
  fi
  if [ -n "$MEMBERSHIP_FIXTURE_LEVEL" ]; then
    cli eval "wp_delete_post($MEMBERSHIP_FIXTURE_LEVEL, true);" >/dev/null 2>&1
    MEMBERSHIP_FIXTURE_LEVEL=""
  fi
  if [ -n "$FIXTURE_PRODUCT" ]; then
    cli eval "wp_delete_post($FIXTURE_PRODUCT, true);" >/dev/null 2>&1
    FIXTURE_PRODUCT=""
  fi
}
trap restore EXIT

# Rutas REST propias registradas (contienen `hwe`), una por línea: `ruta<TAB>MÉTODOS`, ordenadas.
routes() {
  cli eval 'foreach (rest_get_server()->get_routes() as $r => $handlers) {
      if (strpos($r, "hwe") === false) { continue; }
      $m = [];
      foreach ($handlers as $h) { $m = array_merge($m, array_keys((array) ($h["methods"] ?? []))); }
      echo $r . "\t" . implode(",", array_unique($m)) . "\n";
    }' | grep -a '^/' | sort
}

module_flag() { # <id> → true | false | ?
  out="$(docker exec "$(wp_container)" curl -s http://localhost/wp-json/hwe/v1/config \
    | grep -ao "\"$1\":\(true\|false\)" | head -n1 | sed 's/.*://')"
  echo "${out:-?}"
}

# ── static ──────────────────────────────────────────────────────────────────

section_static() {
  echo "· catálogo y archivos de cada módulo"
  PHP_IDS="$(php_ids)"
  TS_IDS="$(ts_ids)"
  if [ -n "$PHP_IDS" ] && [ "$PHP_IDS" = "$TS_IDS" ]; then
    ok "el catálogo de PHP y el de TS coinciden ($(printf '%s\n' "$PHP_IDS" | grep -c .) módulos)"
  else
    fail "el catálogo de PHP y el de TS difieren" "PHP: $(echo $PHP_IDS)  ·  TS: $(echo $TS_IDS)"
  fi

  for id in $PHP_IDS; do
    dir="$PLUGINS/hwe-$id"
    # Módulo que la instancia no lleva: `tools/modules.mjs` lo deja fuera del árbol (solo
    # README.md) pero sigue en el índice de git. No es un plugin roto: se omite.
    if [ ! -f "$dir/hwe-$id.php" ] && git ls-files --error-unmatch "$dir/hwe-$id.php" >/dev/null 2>&1; then
      skip "$id: no elegido en este clon (fuera del disco por tools/modules.mjs)"
      continue
    fi
    missing=""
    [ -f "$dir/hwe-$id.php" ] || missing="$missing hwe-$id.php"
    [ -f "$dir/README.md" ] || missing="$missing README.md"
    [ -f "$dir/MANUAL.md" ] || missing="$missing MANUAL.md"
    if [ -n "$missing" ]; then
      fail "$id: faltan archivos" "$missing"
    elif ! grep -q 'Plugin Name:' "$dir/hwe-$id.php"; then
      fail "$id: la entrada no tiene cabecera «Plugin Name:»"
    else
      ok "$id: entrada, README y MANUAL"
    fi
    mounts="$(grep -c "plugins/hwe-$id:/var/www/html/wp-content/plugins/hwe-$id" "$COMPOSE")"
    if [ "$mounts" -ge 3 ]; then
      ok "$id: montado en los 3 servicios de WordPress"
    else
      fail "$id: montado en $mounts de 3 servicios de $COMPOSE" "sin el montaje el módulo no se puede activar en la pila"
    fi
  done
}

# ── toggle ──────────────────────────────────────────────────────────────────

section_toggle() {
  echo "· encendido y apagado de cada módulo"
  require_stack
  setup_secret
  OUT_ON="$(mktemp)"
  OUT_OFF="$(mktemp)"
  for id in $(php_ids); do
    echo "  [$id]"
    if ! plugin_present "$id"; then
      skip "$id: el plugin no está montado en la pila (recrea con docker compose up -d --no-deps wordpress wp-cron)"
      continue
    fi
    if ! module_selected "$id"; then
      skip "$id: la instancia no lo lleva (clave modules); no se enciende"
      continue
    fi
    remember "$id"

    set_module "$id" off
    flag_off="$(module_flag "$id")"
    routes_off="$(routes)"

    set_module "$id" on
    if [ "$id" = loyalty ]; then
      # Las rutas y el canje existen siempre, pero solo responden con los interruptores
      # encendidos: se encienden de forma temporal y `restore` devuelve la config original.
      loyalty_config_save
      loyalty_config_enable
    fi
    flag_on="$(module_flag "$id")"
    routes_on="$(routes)"

    [ "$flag_off" = false ] && ok "$id apagado: config.modules = false" \
      || fail "$id apagado: config.modules debía ser false" "vale $flag_off"
    [ "$flag_on" = true ] && ok "$id encendido: config.modules = true" \
      || fail "$id encendido: config.modules debía ser true" "vale $flag_on"

    if [ "$id" = loyalty ]; then
      loyalty_checks
    fi

    if [ "$id" = memberships ]; then
      memberships_checks
    fi

    if [ "$id" = abandoned-carts ]; then
      abandoned_carts_tables_check
    fi

    # Rutas que solo existen con el módulo encendido.
    f_off="$(mktemp)"
    f_on="$(mktemp)"
    printf '%s\n' "$routes_off" >"$f_off"
    printf '%s\n' "$routes_on" >"$f_on"
    own="$(comm -13 "$f_off" "$f_on")"
    rm -f "$f_off" "$f_on"
    # Solo las rutas literales (las de expresión regular no se pueden sondear tal cual).
    own="$(printf '%s\n' "$own" | grep -v '(' | grep -v '^$')"
    if [ "$id" = memberships ]; then
      # Las rutas del carné solo responden con `card_enabled`, que este script no enciende. La
      # comprobación de memberships no las incluye; el resto de rutas sí se sondean.
      own="$(printf '%s\n' "$own" | grep -v '/hwe/v1/memberships/card' | grep -v '/hwe/v1/memberships/verify')"
    fi
    if [ -z "$own" ]; then
      ok "$id: no declara rutas REST propias (solo GraphQL o la config)"
      continue
    fi

    # Encendido (ya lo está): las que admiten GET responden algo distinto de 404.
    printf '%s\n' "$own" | while IFS="$(printf '\t')" read -r route methods; do
      case ",$methods," in
        *,GET,*)
          code="$(wp_get "/wp-json$route")"
          if [ "$code" = 404 ]; then
            echo "  FALLA  $id encendido: $route sigue en 404"
          else
            echo "  ok     $id encendido: $route → $code"
          fi
          ;;
        *) echo "  ok     $id encendido: $route registrada ($methods)" ;;
      esac
    done > "$OUT_ON"
    cat "$OUT_ON"
    FAILS=$((FAILS + $(grep -c '^  FALLA' "$OUT_ON")))

    # Apagado: ya no están registradas y responden 404.
    set_module "$id" off
    routes_after="$(routes | cut -f1)"
    printf '%s\n' "$own" | while IFS="$(printf '\t')" read -r route methods; do
      if printf '%s\n' "$routes_after" | grep -qxF "$route"; then
        echo "  FALLA  $id apagado: $route sigue registrada"
      elif [ "$(wp_get "/wp-json$route")" != 404 ]; then
        echo "  FALLA  $id apagado: $route no responde 404"
      else
        echo "  ok     $id apagado: $route → 404"
      fi
    done > "$OUT_OFF"
    cat "$OUT_OFF"
    FAILS=$((FAILS + $(grep -c '^  FALLA' "$OUT_OFF")))

    if [ "$id" = memberships ]; then
      memberships_off_checks
    fi
  done
  rm -f "$OUT_ON" "$OUT_OFF"
  restore
}

# ── i18n ────────────────────────────────────────────────────────────────────

section_i18n() {
  echo "· traducción a un segundo idioma"
  require_stack
  setup_secret
  LOCALE="$(docker exec "$(wp_container)" curl -s http://localhost/wp-json/hwe/v1/config \
    | grep -ao '"locales":"[^"]*"' | head -n1 | sed 's/.*:"//; s/"$//' | cut -d, -f1 | tr -d ' ')"
  if [ -z "$LOCALE" ]; then
    skip "el sitio no declara idiomas secundarios (config.i18n.locales vacío)"
    return 0
  fi
  SUFFIX="$(printf '%s' "$LOCALE" | tr 'A-Z-' 'a-z_')"
  FIXTURE_PRODUCT="$(cli eval "
    \$p = new WC_Product_Simple();
    \$p->set_name('verify-modules');
    \$p->set_status('publish');
    \$p->set_regular_price('1');
    \$p->save();
    update_post_meta(\$p->get_id(), '_hwe_name_$SUFFIX', 'verify-modules-translated');
    echo \$p->get_id();
  " | grep -a '^[0-9][0-9]*$' | tail -n1)"
  if [ -z "$FIXTURE_PRODUCT" ]; then
    fail "no se pudo crear el producto de prueba (¿WooCommerce activo?)"
    return 0
  fi
  echo "  (producto de prueba #$FIXTURE_PRODUCT, idioma $LOCALE)"

  q="{\"query\":\"{ product(id: \\\"$FIXTURE_PRODUCT\\\", idType: DATABASE_ID) { name translation(locale: \\\"$LOCALE\\\") { name } other: translation(locale: \\\"zz\\\") { name } } }\"}"
  out="$(bff "$q")"
  check "la traducción guardada llega por Product.translation($LOCALE)" "$out" '"translation":\{"name":"verify-modules-translated"\}'
  check "un idioma no declarado no devuelve traducción" "$out" '"other":null'
}

# ── country ─────────────────────────────────────────────────────────────────

section_country() {
  echo "· paquete de país"
  require_stack
  COUNTRY="$(docker exec "$(wp_container)" curl -s http://localhost/wp-json/hwe/v1/config \
    | grep -ao '"country":"[A-Z][A-Z]"' | head -n1 | sed 's/.*:"//; s/"$//')"
  if [ -z "$COUNTRY" ]; then
    skip "la config no expone el país por defecto de la tienda"
    return 0
  fi
  setup_secret
  packs="$(cli eval 'echo implode(",", array_keys(hwe_geo_packs()));' | grep -a '^[a-z]' | tail -n1)"
  packs="$(printf '%s' "$packs" | tr 'A-Z' 'a-z')"
  check "el núcleo trae el paquete genérico" "$packs" '(^|,)generic(,|$)'
  check "el núcleo trae el paquete de Colombia (co)" "$packs" '(^|,)co(,|$)'

  out="$(bff_curl GET /wp-json/hwe/v1/geo "")"
  lower="$(printf '%s' "$COUNTRY" | tr 'A-Z' 'a-z')"
  if printf ',%s,' "$packs" | grep -q ",$lower,"; then
    check "/hwe/v1/geo sirve el paquete de $COUNTRY, sin fallback" "$out" "\"country\":\"$COUNTRY\".*\"fallback\":false"
  else
    # Sin paquete para el país: el contrato es caer al genérico DECLARÁNDOLO (`fallback`), nunca
    # inventar divisiones ni servir en silencio un paquete de otro país.
    check "/hwe/v1/geo cae al genérico declarando el fallback para $COUNTRY" "$out" "\"country\":\"generic\".*\"fallback\":true.*\"requested\":\"$COUNTRY\""
  fi
}

# ── integration ─────────────────────────────────────────────────────────────

section_integration() {
  echo "· módulo external-integration"
  require_stack
  if ! plugin_present external-integration; then
    skip "external-integration no está montado en la pila"
    return 0
  fi
  if ! module_selected external-integration; then
    skip "external-integration: la instancia no lo lleva (clave modules)"
    return 0
  fi
  # Sin una IP en la lista, la puerta no deja pasar a nadie y cada comprobación fallaría por la
  # misma causa: se dice una vez y se omite.
  if ! docker exec "$(wp_container)" printenv WORDPRESS_CONFIG_EXTRA 2>/dev/null \
    | grep -q "'HWE_INTEGRATION_ALLOWED_IPS', '[^']"; then
    skip "HWE_INTEGRATION_ALLOWED_IPS está vacío en la pila (ver la cabecera del script: exportarlo y recrear wordpress)"
    return 0
  fi
  remember external-integration
  set_module external-integration on
  if sh backend/scripts/verify-integration.sh all; then
    ok "verify-integration.sh all"
  else
    fail "verify-integration.sh all"
  fi
  restore
}

case "$SECTION" in
  static) section_static ;;
  toggle) section_toggle ;;
  i18n) section_i18n ;;
  country) section_country ;;
  integration) section_integration ;;
  all) section_static; section_toggle; section_i18n; section_country; section_integration ;;
  *)
    echo "sección desconocida: $SECTION (static|toggle|i18n|country|integration|all)"
    exit 2
    ;;
esac

echo
if [ "$STRICT" = 1 ] && [ "$SKIPS" -gt 0 ]; then
  echo "$SKIPS comprobación(es) omitida(s): con --strict cuentan como fallo"
  FAILS=$((FAILS + SKIPS))
fi
if [ "$FAILS" -eq 0 ]; then
  if [ "$SKIPS" -gt 0 ]; then echo "TODO OK ($SKIPS omitida(s))"; else echo "TODO OK"; fi
else
  echo "$FAILS comprobación(es) fallida(s)"
fi
[ "$FAILS" -gt 255 ] && FAILS=255
exit "$FAILS"
