#!/bin/sh
# ============================================================================
#  deploy-remote.sh — El despliegue en el servidor (lo lanza cd.yml por SSH).
#
#  Se ejecuta desde la raíz del checkout del servidor (`DEPLOY_PATH`) y siempre en la
#  versión del commit que se despliega: cd.yml hace `git fetch` y lo extrae con
#  `git show <sha>:.github/scripts/deploy-remote.sh` a un temporal antes de lanzarlo,
#  así que el checkout puede cambiar sin que el script cambie a mitad de ejecución.
#
#  Uso:  DEPLOY_SHA=<sha> [DEPLOY_REF=<tag>] sh deploy-remote.sh backup|deploy
#
#    backup   copia de la base de datos con el contenedor `backup` de la pila que corre
#             (sin tocar el checkout) y exige un volcado de los últimos 15 minutos.
#    deploy   1. falla si el checkout tiene cambios locales en ficheros versionados;
#             2. `git checkout --detach <sha>` (la versión desplegada, tag o commit);
#             3. comprueba la configuración ANTES de tocar la pila: `docker compose
#                config`, `ADMIN_DOMAIN` si un sitio de `caddy/conf.d/` la usa, y
#                `caddy validate` con los mismos montajes y variables que el contenedor.
#                Si algo falla, vuelve el checkout a donde estaba y sale con error: la
#                pila sigue como estaba;
#             4. `pull frontend`, `up -d --remove-orphans`, recarga de Caddy y limpieza
#                de imágenes sin etiqueta.
#
#  Ficheros de Compose: nunca se pasa `-f`, que anula `COMPOSE_FILE` y dejaba fuera las
#  capas de la instancia (`COMPOSE_FILE=docker-compose.prod.yml:docker-compose.<capa>.yml`;
#  con `--remove-orphans`, además, quitaba sus servicios). `COMPOSE_FILE` sale, como en
#  `docker compose`, del entorno o de `.env.prod` (leído como datos con
#  `backend/scripts/lib/load-env.sh`), y sin ninguno de los dos es
#  `docker-compose.prod.yml`. Se exporta explícita para no depender de que la versión de
#  Compose del servidor lea `COMPOSE_FILE` del `--env-file`.
#
#  Variables: DEPLOY_SHA (obligatoria, SHA completo), DEPLOY_REF (solo informativa),
#  DEPLOY_ENV_FILE (por defecto `.env.prod`), FRONTEND_IMAGE (la usa Compose).
# ============================================================================
set -eu

MODE=${1-}
SHA=${DEPLOY_SHA-}
REF=${DEPLOY_REF:-$SHA}
ENV_FILE=${DEPLOY_ENV_FILE:-.env.prod}

die() {
  printf '::error::%s\n' "$*" >&2
  exit 1
}

case "$MODE" in
  backup | deploy) ;;
  *) die "Uso: DEPLOY_SHA=<sha> sh deploy-remote.sh backup|deploy" ;;
esac

case "$SHA" in
  '' | *[!0-9a-f]*) die "DEPLOY_SHA no es un SHA de commit: «${SHA}»." ;;
esac
if [ "${#SHA}" -ne 40 ] && [ "${#SHA}" -ne 64 ]; then
  die "DEPLOY_SHA debe ser un SHA completo (40 o 64 caracteres)."
fi

[ -f "$ENV_FILE" ] || die "No existe ${ENV_FILE} en $(pwd)."
git rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
  die "$(pwd) no es un checkout de git: el CD necesita el repositorio clonado (docs/DEPLOYMENT.md)."
git cat-file -e "${SHA}^{commit}" 2>/dev/null ||
  die "El commit ${SHA} no está en el checkout del servidor (¿falló git fetch?)."

# El lector de .env del núcleo, de la MISMA versión que este script.
LIB="$(mktemp)"
trap 'rm -f "$LIB"' EXIT
git show "${SHA}:backend/scripts/lib/load-env.sh" >"$LIB"
# shellcheck source=/dev/null
. "$LIB"

# Valor de una variable como la vería `docker compose`: el entorno gana al fichero.
env_value() {
  (
    hwe_load_env "$ENV_FILE"
    eval "printf '%s' \"\${$1:-}\""
  )
}

COMPOSE_FILE="$(env_value COMPOSE_FILE)"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
export COMPOSE_FILE

compose() {
  docker compose --env-file "$ENV_FILE" "$@"
}

# ── backup ───────────────────────────────────────────────────────────────────
if [ "$MODE" = backup ]; then
  echo "Copia previa con COMPOSE_FILE=${COMPOSE_FILE}"
  compose exec -T backup /bin/sh /opt/hwe/scripts/backup-cron.sh manual
  # Una corrida omitida (ya había otra en curso) también sale con éxito: se exige un
  # volcado de los últimos 15 minutos y con contenido.
  if [ -z "$(find backups -maxdepth 1 -name 'db-*.sql.gz' -size +0 -mmin -15 2>/dev/null)" ]; then
    die "No hay un volcado de la base de datos de los últimos 15 minutos: se aborta el despliegue."
  fi
  exit 0
fi

# ── deploy ───────────────────────────────────────────────────────────────────
DIRTY="$(git status --porcelain --untracked-files=no)"
if [ -n "$DIRTY" ]; then
  printf '%s\n' "$DIRTY" >&2
  die "El checkout del servidor tiene cambios locales en ficheros versionados: no se despliega encima. Llévalos al repositorio (o descártalos) y repite."
fi

PREV="$(git symbolic-ref -q --short HEAD || git rev-parse HEAD)"
restore() {
  git -c advice.detachedHead=false checkout -q "$PREV" ||
    printf '::error::No se pudo volver el checkout a %s: hazlo a mano.\n' "$PREV" >&2
}
fail_restore() {
  printf '::error::%s\n' "$*" >&2
  restore
  printf '::error::La pila no se ha tocado y el checkout vuelve a %s.\n' "$PREV" >&2
  exit 1
}

echo "Desplegando ${REF} (${SHA}); antes: ${PREV}"
git -c advice.detachedHead=false checkout -q --detach "$SHA" ||
  die "No se pudo pasar el checkout a ${SHA} (¿ficheros sin versionar que lo impiden?)."

echo "COMPOSE_FILE=${COMPOSE_FILE}"
OLD_IFS=$IFS
IFS=:
for file in $COMPOSE_FILE; do
  [ -f "$file" ] || { IFS=$OLD_IFS; fail_restore "COMPOSE_FILE lista ${file}, que no existe en ${REF}."; }
done
IFS=$OLD_IFS

compose config --quiet || fail_restore "docker compose config falla con COMPOSE_FILE=${COMPOSE_FILE}."

# Un sitio de caddy/conf.d/ con `{$ADMIN_DOMAIN}` (caddy/admin.caddy.example) y la
# variable vacía deja a Caddy sin arrancar, y con él todo el sitio. Se dice claro antes.
if [ -z "$(env_value ADMIN_DOMAIN)" ]; then
  for site in caddy/conf.d/*.caddy; do
    [ -f "$site" ] || continue
    # shellcheck disable=SC2016 # el literal del Caddyfile, no una expansión
    if grep -qF '{$ADMIN_DOMAIN}' "$site"; then
      fail_restore "${site} usa ADMIN_DOMAIN y está vacía en ${ENV_FILE}: defínela (ADMIN_DOMAIN=admin.<dominio>) o retira ese fichero."
    fi
  done
fi

# La configuración de Caddy tal y como la cargará el contenedor (mismos montajes y
# variables), sin parar el que sirve: con un error, Caddy no arranca y cae todo.
compose run --rm --no-deps -T --entrypoint caddy caddy \
  validate --adapter caddyfile --config /etc/caddy/Caddyfile >/dev/null ||
  fail_restore "caddy validate falla (Caddyfile, caddy/conf.d, site.d o admin.d, o sus variables en ${ENV_FILE})."

# A partir de aquí la pila cambia. Si algo falla, se vuelve atrás desplegando la
# etiqueta anterior (Actions → CD, «Use workflow from» = esa etiqueta).
compose pull frontend
compose up -d --remove-orphans
# Recarga el Caddyfile sin cortar conexiones (si cambió).
compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
# Quita las imágenes sin etiqueta; las etiquetadas (la versión anterior) se conservan
# para volver atrás sin descargar.
docker image prune -f >/dev/null
echo "Desplegado ${REF} (${SHA})."
