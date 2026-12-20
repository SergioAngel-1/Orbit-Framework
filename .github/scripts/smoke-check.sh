#!/bin/sh
# ============================================================================
#  smoke-check.sh — Comprobación tras desplegar (cd.yml, staging y producción).
#
#  Uso:  [SMOKE_BASIC_AUTH=usuario:clave] sh smoke-check.sh <URL base>
#
#  1. OBLIGATORIO: `/api/health?ready=1` responde 2xx (con reintentos mientras arranca
#     el frontend nuevo). `/api/*` queda fuera de la basic auth de un entorno de pruebas
#     (caddy/site.d/basic-auth.caddy.example), así que no necesita credenciales.
#  2. Las rutas reales (`SMOKE_PATHS`, por defecto `/ /robots.txt /sitemap.xml`) tienen
#     que responder por debajo de 400. Un 401 detrás de una basic auth:
#       · sin `SMOKE_BASIC_AUTH`, se SALTA con un aviso (no se puede comprobar sin la
#         clave, y no es un fallo del despliegue);
#       · con `SMOKE_BASIC_AUTH` (secreto del entorno de GitHub), es un FALLO: las
#         credenciales no valen.
#     Cualquier otro código de 400 o más, o no obtener respuesta, es un fallo.
#
#  Las credenciales llegan por el entorno (nunca interpoladas en el workflow) y solo se
#  mandan si están definidas. `SMOKE_HEALTH_RETRIES` (por defecto 12, cada 5 s) y
#  `SMOKE_PATHS` se pueden cambiar; los tests usan 0 reintentos.
# ============================================================================
set -eu

BASE=${1-}
[ -n "$BASE" ] || {
  echo "::error::Uso: sh smoke-check.sh <URL base>" >&2
  exit 1
}
BASE=${BASE%/}
AUTH=${SMOKE_BASIC_AUTH:-}
PATHS=${SMOKE_PATHS:-/ /robots.txt /sitemap.xml}
RETRIES=${SMOKE_HEALTH_RETRIES:-12}

# curl con las credenciales solo si las hay.
fetch() {
  if [ -n "$AUTH" ]; then
    curl -u "$AUTH" "$@"
  else
    curl "$@"
  fi
}

if ! fetch -fsS --retry "$RETRIES" --retry-delay 5 --retry-all-errors \
  -o /dev/null "${BASE}/api/health?ready=1"; then
  echo "::error::${BASE}/api/health?ready=1 no responde 2xx: el frontend nuevo no está listo." >&2
  exit 1
fi
echo "200 /api/health?ready=1"

FAILED=0
for path in $PATHS; do
  if ! code="$(fetch -sS -o /dev/null -w '%{http_code}' "${BASE}${path}")"; then
    echo "::error::${path}: sin respuesta." >&2
    FAILED=1
    continue
  fi
  case "$code" in
    [23]??) echo "${code} ${path}" ;;
    401)
      if [ -n "$AUTH" ]; then
        echo "::error::401 ${path}: SMOKE_BASIC_AUTH no vale para la basic auth del sitio." >&2
        FAILED=1
      else
        echo "::notice::401 ${path}: protegida con basic auth; se salta. Define el secreto SMOKE_BASIC_AUTH (usuario:clave) en el entorno para comprobarla."
      fi
      ;;
    *)
      echo "::error::${code} ${path}" >&2
      FAILED=1
      ;;
  esac
done

exit "$FAILED"
