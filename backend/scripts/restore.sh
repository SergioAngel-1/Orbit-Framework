#!/bin/sh
# ============================================================================
#  restore.sh — Restauración de la base de datos y de wp-content/uploads.
#
#  Contraparte de backup.sh. Restaura un backup creado por ese script:
#    - DB:      db-YYYYmmdd-HHMMSS.sql.gz   → importado al contenedor `db`.
#    - Uploads: uploads-YYYYmmdd-HHMMSS.tar.gz → extraído a backend/wp-content.
#
#  Uso:
#    sh backend/scripts/restore.sh [--env-file <fichero>] [--identity <clave-age>] \
#                                  <db-....sql.gz[.age]> [uploads-....tar.gz[.age]]
#
#  Copias cifradas (`.age`, ver backup-cron.sh): se descifran con la clave PRIVADA de
#  `age` que pases con `--identity` (o en BACKUP_AGE_IDENTITY), a un temporal de
#  TMPDIR que se borra al salir, antes de comprobar nada. Necesita `age` en esta
#  máquina (`apt install age`, `brew install age`).
#
#  Ejemplos:
#    sh backend/scripts/restore.sh backups/db-20260619-030000.sql.gz \
#                                  backups/uploads-20260619-030000.tar.gz
#    # Producción (como en DEPLOYMENT.md), también con varios ficheros de compose:
#    COMPOSE_FILE=docker-compose.prod.yml:docker-compose.extra.yml \
#      sh backend/scripts/restore.sh --env-file .env.prod backups/db-….sql.gz backups/uploads-….tar.gz
#
#  `--env-file` (por defecto `.env`): de ahí salen las credenciales de la base de datos, y
#  `docker compose` lo recibe tal cual. `COMPOSE_FILE` la lee el propio `docker compose`,
#  así que admite la lista con `:` (antes iba a `-f`, que la tomaba como un solo fichero).
#
#  Tras importar, `after-restore.sh` (en el servicio `wpcli`) repara los plugins del núcleo
#  y pide la revalidación de la caché del frontend: en un servidor nuevo `active_plugins`
#  puede apuntar a carpetas que la copia no trae (ver ese script). Los plugins tienen que
#  estar instalados: en un servidor nuevo, `docker compose run --rm wpcli` ANTES.
#
#  SEGURIDAD: la restauración SOBREESCRIBE datos. Pide confirmación explícita.
#  Probar SIEMPRE en un entorno de staging antes de producción (ver RUNBOOK.md).
#
#  Garantías (ver backup.sh): la contraseña va por MYSQL_PWD, no por `-p…`; el volcado
#  se descomprime a un archivo temporal y se comprueba ANTES de tocar la base de datos
#  (en `gunzip | mariadb`, sin `pipefail`, un archivo corrupto o truncado «restauraba»
#  con éxito sin importar nada); y la integridad de los archivos se verifica antes de
#  pedir la confirmación destructiva.
# ============================================================================
set -eu

HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
# shellcheck source=lib/load-env.sh
. "$HERE/lib/load-env.sh"

fail() {
  echo "✗ $*" >&2
  exit 1
}

usage() {
  echo "Uso: sh backend/scripts/restore.sh [--env-file <fichero>] [--identity <clave-age>] <db-....sql.gz[.age]> [uploads-....tar.gz[.age]]" >&2
  exit 1
}

ENV_FILE=".env"
ENV_FILE_GIVEN=0
IDENTITY="${BACKUP_AGE_IDENTITY:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --identity)
      [ $# -ge 2 ] || usage
      IDENTITY="$2"
      shift 2
      ;;
    --identity=*)
      IDENTITY="${1#--identity=}"
      shift
      ;;
    --env-file)
      [ $# -ge 2 ] || usage
      ENV_FILE="$2"
      ENV_FILE_GIVEN=1
      shift 2
      ;;
    --env-file=*)
      ENV_FILE="${1#--env-file=}"
      ENV_FILE_GIVEN=1
      shift
      ;;
    --) shift; break ;;
    -*) usage ;;
    *) break ;;
  esac
done

DB_DUMP="${1:-}"
UPLOADS_TAR="${2:-}"

[ -n "$DB_DUMP" ] || usage
if [ "$ENV_FILE_GIVEN" = 1 ] && [ ! -f "$ENV_FILE" ]; then
  fail "No existe el fichero de entorno: $ENV_FILE"
fi
[ -f "$DB_DUMP" ] || fail "No existe el volcado de DB: $DB_DUMP"
if [ -n "$UPLOADS_TAR" ]; then
  [ -f "$UPLOADS_TAR" ] || fail "No existe el archivo de uploads: $UPLOADS_TAR"
fi

# Temporales de esta restauración (descifrado e importación), en una carpeta propia
# que se borra al salir, también si algo falla.
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# Copias cifradas: se descifran ANTES de cualquier comprobación, sin tocar nada.
decrypt_to() {
  [ -n "$IDENTITY" ] || fail "$1 está cifrado: pasa la identidad de age (su clave privada) con --identity <fichero> o BACKUP_AGE_IDENTITY."
  [ -f "$IDENTITY" ] || fail "No existe el fichero de identidad de age: $IDENTITY"
  command -v age >/dev/null 2>&1 || fail "Falta \`age\` para descifrar $1 (apt install age / brew install age)."
  age -d -i "$IDENTITY" -o "$2" "$1" || fail "No se pudo descifrar $1 con $IDENTITY (¿clave equivocada o archivo dañado?)."
}
DB_SOURCE="$DB_DUMP"
UPLOADS_SOURCE="$UPLOADS_TAR"
case "$DB_DUMP" in
  *.age)
    decrypt_to "$DB_DUMP" "$TMP_DIR/db.sql.gz"
    DB_DUMP="$TMP_DIR/db.sql.gz"
    ;;
esac
case "$UPLOADS_TAR" in
  *.age)
    decrypt_to "$UPLOADS_TAR" "$TMP_DIR/uploads.tar.gz"
    UPLOADS_TAR="$TMP_DIR/uploads.tar.gz"
    ;;
esac

# Integridad ANTES de pedir confirmación: un archivo corrupto o truncado se descubre aquí,
# no a mitad de una restauración que ya ha empezado a sobrescribir datos.
gzip -t "$DB_DUMP" || fail "El volcado está corrupto o truncado: $DB_SOURCE"
if [ -n "$UPLOADS_TAR" ]; then
  gzip -t "$UPLOADS_TAR" || fail "El archivo de uploads está corrupto o truncado: $UPLOADS_SOURCE"
fi

# MYSQL_USER, MYSQL_PASSWORD y MYSQL_DATABASE del fichero de entorno, leído como datos
# (no `. ./.env`).
hwe_load_env "$ENV_FILE"
DB_USER="${MYSQL_USER:-wordpress}"
DB_PASS="${MYSQL_PASSWORD:-wordpress}"
DB_NAME="${MYSQL_DATABASE:-wordpress}"

# `COMPOSE_FILE` (del entorno o del fichero de entorno) la interpreta `docker compose`,
# con su separador (`:`; `COMPOSE_PATH_SEPARATOR` si se cambia).
if [ -n "${COMPOSE_FILE:-}" ]; then
  export COMPOSE_FILE
fi
compose() {
  if [ "$ENV_FILE_GIVEN" = 1 ]; then
    docker compose --env-file "$ENV_FILE" "$@"
  else
    docker compose "$@"
  fi
}

echo "⚠️  Vas a RESTAURAR y SOBREESCRIBIR:"
echo "    DB '$DB_NAME'  ←  $DB_SOURCE"
[ -n "$UPLOADS_TAR" ] && echo "    uploads        ←  $UPLOADS_SOURCE"
printf "    ¿Continuar? Escribe 'restore' para confirmar: "
read -r CONFIRM
if [ "$CONFIRM" != "restore" ]; then
  echo "Cancelado."
  exit 1
fi

echo "→ Verificando que el contenedor 'db' está arriba…"
compose ps db >/dev/null 2>&1 || fail "El servicio 'db' no está corriendo."

echo "→ Restaurando base de datos…"
TMP_SQL="$TMP_DIR/import.sql"
gunzip -c "$DB_DUMP" > "$TMP_SQL" || fail "No se pudo descomprimir el volcado: $DB_DUMP"
[ -s "$TMP_SQL" ] || fail "El volcado está vacío: $DB_DUMP"
# MYSQL_PWD (no -p…): ver backup.sh. El dump recrea las tablas.
export MYSQL_PWD="$DB_PASS"
compose exec -T -e MYSQL_PWD db \
  mariadb -u"$DB_USER" "$DB_NAME" < "$TMP_SQL" \
  || fail "La importación en la base de datos falló; el estado de '$DB_NAME' es incierto."

if [ -n "$UPLOADS_TAR" ]; then
  echo "→ Restaurando uploads…"
  tar -xzf "$UPLOADS_TAR" -C backend/wp-content || fail "No se pudieron extraer los uploads."
fi

echo "→ Limpiando caché de objetos (Redis) para evitar datos obsoletos…"
compose exec -T redis redis-cli FLUSHALL >/dev/null 2>&1 || \
  echo "  (no se pudo limpiar Redis; hazlo manualmente si procede)"

# La copia no guarda `wp-content/plugins`: en un servidor nuevo `active_plugins` puede
# apuntar a carpetas que no existen y el catálogo daría 500. `after-restore.sh` lo repara
# dentro de `wpcli` y pide revalidar la caché del frontend.
echo "→ Reparando plugins del núcleo y revalidando la caché del frontend…"
if ! compose run --rm -T wpcli /scripts/after-restore.sh; then
  echo "✗ La base de datos está restaurada, pero after-restore.sh falló: revisa los plugins" >&2
  echo "  (wp plugin list) y vuelve a ejecutar 'docker compose run --rm -T wpcli /scripts/after-restore.sh'." >&2
  exit 1
fi

echo "✓ Restauración completada."
echo "  Verifica: login en /wp-admin, catálogo en el frontend y un pedido de prueba."
echo "  Si rotaste secretos, revisa que .env coincide con el entorno restaurado."
