#!/bin/sh
# ============================================================================
#  warm-cache.sh — Calienta la caché ISR después de un despliegue.
#
#  Uso (en el servidor, desde la raíz del repo):
#     PUBLIC_DOMAIN=tienda.example.com sh backend/scripts/warm-cache.sh
#     sh backend/scripts/warm-cache.sh https://tienda.example.com    # o así
#
#  Variables:
#     WARM_MAX_URLS    cuántas URLs del sitemap recorrer (default 120; 0 = todas)
#     WARM_OFFSET      cuántas URLs del sitemap saltarse al principio (default 0)
#     WARM_KEY_ROUTES  0 = no pedir las rutas clave (default 1)
#     WARM_TIMEOUT     timeout por URL en segundos (default 90)
#     WARM_CONCURRENCY peticiones en paralelo (default 3; 1 = secuencial)
#     WARM_DELAY       pausa entre peticiones de cada worker en segundos (default 0)
#     WARM_ROUTES      rutas clave, separadas por espacios (default: "/"; vacía = "/").
#                      En el CD, la variable del repo `WARM_ROUTES`. El resto de rutas
#                      sale del sitemap, que conoce las reales de la instancia.
#     HWE_REVALIDATION_SECRET  secreto de la firma HWE. Con él, ANTES de pedir nada
#                      se manda un `POST /api/revalidate` firmado con `{"tag":"*"}`
#                      (todas las etiquetas) y cada ruta clave se pide dos veces.
#                      Nunca se imprime. Sin él, se avisa y se calienta como siempre.
#     WARM_ENV_FILE    fichero .env del que leer HWE_REVALIDATION_SECRET si no está en
#                      el entorno (el CD pasa `.env.prod` del servidor).
#     WARM_REVALIDATE  0 = no revalidar (default 1; la pasada en segundo plano del CD).
#     WARM_REGEN_WAIT  segundos entre la primera pasada de rutas clave y la segunda,
#                      para que la regeneración en segundo plano termine (default 5).
#
#  Recomendado: una vez en primer plano, acotada, antes de dejar entrar al
#  público, y otra en SEGUNDO PLANO con el resto del sitemap
#  (`WARM_OFFSET=120 WARM_MAX_URLS=0 WARM_KEY_ROUTES=0`).
#
#  ── Por qué existe ─────────────────────────────────────────────────────────
#  Cada despliegue deja en frío las páginas ISR del build anterior (el volumen
#  `next_cache` conserva el Data Cache, pero las páginas se regeneran). Con la
#  caché fría el sitio regenera las páginas bajo demanda, y si quien las pide
#  primero es el público y los rastreadores a la vez, la estampida satura
#  WordPress, las peticiones se estorban entre sí y ninguna termina. Como una
#  petición abortada NO entra en el Data Cache de Next, el sitio tampoco se
#  calienta con los intentos fallidos: se queda atascado.
#
#  Este script convierte esa estampida en una cola ORDENADA. Va con 3 peticiones
#  en paralelo por defecto: WordPress tiene 5 workers (apache-mpm.conf) y el
#  resto de la capacidad queda para el público. Con `WARM_CONCURRENCY=1` vuelve
#  al modo estrictamente secuencial de antes.
#
#  ── Por qué revalida antes (v2.16.2) ───────────────────────────────────────
#  La imagen se construye SIN WordPress: las páginas estáticas/ISR (portada,
#  catálogo…) se prerenderizan con datos vacíos y Next las da por FRESCAS durante
#  su ventana de revalidación (300 s). Un GET devuelve `x-nextjs-cache: HIT` con la
#  página vacía y no la regenera. El `POST /api/revalidate` firmado marca todas las
#  etiquetas como obsoletas: el siguiente GET sirve lo viejo y dispara la
#  regeneración (stale-while-revalidate), y el segundo ya trae los datos. Marcar
#  como obsoleto no es purgar: el Data Cache sigue ahí, y la regeneración tira de él.
#
#  ── Lo que NO hace, a propósito ────────────────────────────────────────────
#  No borra ninguna caché. El Data Cache (respuestas de WordPress, por contenido)
#  sobrevive al despliegue queriendo: con él caliente, regenerar una página cuesta
#  una consulta; con él frío, decenas. Purgarlo deja el sitio regenerando todo
#  bajo demanda contra un WordPress que comparte CPU, que es justo lo que esto
#  evita.
# ============================================================================

set -eu

# Firma interna (la misma que el BFF y WordPress): lib/internal-sign.sh.
WARM_HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib/internal-sign.sh
. "$WARM_HERE/lib/internal-sign.sh"

# ── Modo trabajador ──────────────────────────────────────────────────────────
# `xargs` no puede llamar a una función del shell padre, así que cada worker es
# este mismo script invocado con `--una <url>`: imprime una línea TSV con el
# resultado y sale. Los parámetros llegan por entorno (más abajo se exportan).
una() {
    url="$1"
    ini=$(date +%s)
    cod=$(curl -s -o /dev/null -w '%{http_code}' -m "$WARM_TIMEOUT" "$url" 2>/dev/null || echo 000)
    fin=$(date +%s)
    printf '%s\t%s\t%s\n' "$cod" "$((fin - ini))" "$url"
    [ "$WARM_DELAY" = "0" ] || sleep "$WARM_DELAY"
}

if [ "${1:-}" = "--una" ]; then
    shift
    una "${1:?falta la URL}"
    exit 0
fi

BASE="${1:-https://${PUBLIC_DOMAIN:-localhost}}"
BASE="${BASE%/}"
MAX_URLS="${WARM_MAX_URLS:-120}"
OFFSET="${WARM_OFFSET:-0}"
KEY_ROUTES="${WARM_KEY_ROUTES:-1}"
WARM_TIMEOUT="${WARM_TIMEOUT:-90}"
WARM_CONCURRENCY="${WARM_CONCURRENCY:-3}"
WARM_DELAY="${WARM_DELAY:-0}"

# Un valor no numérico o 0 caería en un bucle raro: se normaliza a 1 (secuencial).
case "$WARM_CONCURRENCY" in
    ''|*[!0-9]*) WARM_CONCURRENCY=1 ;;
    0) WARM_CONCURRENCY=1 ;;
esac

REVALIDATE="${WARM_REVALIDATE:-1}"
WARM_REGEN_WAIT="${WARM_REGEN_WAIT:-5}"
case "$WARM_REGEN_WAIT" in
    ''|*[!0-9]*) WARM_REGEN_WAIT=5 ;;
esac

export WARM_TIMEOUT WARM_DELAY

# ── Revalidación firmada ─────────────────────────────────────────────────────
# Lee el secreto del entorno o, si falta, de `WARM_ENV_FILE` (última asignación,
# sin `export ` delante ni comillas alrededor). No se imprime nunca.
leer_secreto() {
    if [ -n "${HWE_REVALIDATION_SECRET:-}" ]; then
        printf '%s' "$HWE_REVALIDATION_SECRET"
        return 0
    fi
    [ -n "${WARM_ENV_FILE:-}" ] && [ -r "$WARM_ENV_FILE" ] || return 0
    valor=$(sed -n 's/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}HWE_REVALIDATION_SECRET=//p' "$WARM_ENV_FILE" \
        | tail -n 1 | tr -d '\r')
    case "$valor" in
        \"*\") valor="${valor#\"}"; valor="${valor%\"}" ;;
        \'*\') valor="${valor#\'}"; valor="${valor%\'}" ;;
    esac
    printf '%s' "$valor"
}

# Devuelve 0 si `/api/revalidate` aceptó la revalidación de todas las etiquetas.
# La firma es la interna, con hora (`lib/internal-sign.sh`, la misma que usa WordPress):
# HMAC-SHA256 sobre método, ruta, hora y cuerpo. Al curl solo le llega la firma, nunca el
# secreto.
revalidar_todo() {
    secreto=$(leer_secreto)
    if [ -z "$secreto" ]; then
        echo "-- AVISO: sin HWE_REVALIDATION_SECRET (ni en el entorno ni en WARM_ENV_FILE):"
        echo "   no se revalida. Las páginas del build pueden salir vacías hasta que"
        echo "   venza su ventana de revalidación. --"
        echo
        return 1
    fi
    if ! command -v openssl >/dev/null 2>&1; then
        echo "-- AVISO: no hay openssl para firmar; no se revalida. --"
        echo
        return 1
    fi
    cuerpo='{"tag":"*"}'
    hwe_sign POST "${BASE}/api/revalidate" "$cuerpo" "$secreto" || true
    secreto=""
    cod=$(curl -s -o /dev/null -w '%{http_code}' -m 30 -X POST \
        -H 'content-type: application/json' \
        -H "X-HWE-Timestamp: ${HWE_SIGN_TS}" \
        -H "X-HWE-Content-SHA256: ${HWE_SIGN_SHA}" \
        -H "X-HWE-Nonce: ${HWE_SIGN_NONCE}" \
        -H "X-HWE-Internal-Signature: ${HWE_SIGN_SIG}" \
        --data-binary "$cuerpo" \
        "${BASE}/api/revalidate" 2>/dev/null || echo 000)
    if [ "$cod" = "200" ]; then
        echo "-- Revalidadas todas las etiquetas (POST /api/revalidate: 200) --"
        echo
        return 0
    fi
    echo "-- AVISO: POST /api/revalidate respondió ${cod}; se calienta sin revalidar. --"
    echo
    return 1
}

# Rutas que se calientan SIEMPRE y en primer lugar: son las de más tráfico y las
# que un visitante ve antes de que ningún rastreador llegue al sitemap. Por defecto
# solo la portada: las del starter (`/products`, `/about`…) daban 404 en una
# instancia que no las tiene, y el sitemap ya trae las rutas reales.
RUTAS_CLAVE="${WARM_ROUTES:-/}"

lista=$(mktemp)
resultados=$(mktemp)
trap 'rm -f "$lista" "$resultados"' EXIT INT TERM

echo "== Calentando caché ISR de ${BASE} =="
echo "   (${WARM_CONCURRENCY} en paralelo; WordPress tiene 5 workers)"
echo

revalidado=0
if [ "$REVALIDATE" != "0" ] && revalidar_todo; then
    revalidado=1
fi

# Tras revalidar, una primera pasada por las rutas clave: sirve la página vieja y
# dispara su regeneración. La segunda (con el resto, más abajo) ya comprueba.
if [ "$revalidado" = "1" ] && [ "$KEY_ROUTES" != "0" ]; then
    echo "-- Rutas clave: primera pasada (dispara la regeneración) --"
    for r in $RUTAS_CLAVE; do
        una "${BASE}${r}" | while IFS="$(printf '\t')" read -r cod seg url; do
            printf '  disparo %3s  %3ss  %s\n' "$cod" "$seg" "$url"
        done
    done
    [ "$WARM_REGEN_WAIT" = "0" ] || sleep "$WARM_REGEN_WAIT"
    echo
fi

if [ "$KEY_ROUTES" != "0" ]; then
    echo "-- Rutas clave --"
    for r in $RUTAS_CLAVE; do
        printf '%s\n' "${BASE}${r}" >> "$lista"
    done
fi

# El sitemap raíz es un ÍNDICE que apunta a sitemaps por segmento; hay que bajar
# los dos niveles. `grep -o` sobre <loc> basta y evita dependencias.
echo "-- Sitemap (desde la ${OFFSET}, hasta ${MAX_URLS} URLs; 0 = todas) --"
sitemap=$(curl -s -m 30 "${BASE}/sitemap.xml" 2>/dev/null || true)
indices=$(printf '%s' "$sitemap" | grep -o '<loc>[^<]*</loc>' | sed 's|<loc>||;s|</loc>||' || true)

if [ -z "$sitemap" ]; then
    echo "  (no se pudo leer ${BASE}/sitemap.xml; se omite este bloque)"
else
    urls=""
    for s in $indices; do
        case "$s" in
            */sitemap/*.xml|*/sitemap.xml)
                hijas=$(curl -s -m 30 "$s" 2>/dev/null \
                    | grep -o '<loc>[^<]*</loc>' | sed 's|<loc>||;s|</loc>||' || true)
                urls="${urls} ${hijas}"
                ;;
            *)
                urls="${urls} ${s}"
                ;;
        esac
    done

    # Con `seo.robots` en `noindex` (entorno de pruebas) el sitemap sale vacío a
    # propósito: no es un error, pero solo quedan las rutas clave (`WARM_ROUTES`).
    if [ -z "$(printf '%s' "$urls" | tr -d ' \n')" ]; then
        echo "  AVISO: el sitemap no trae URLs (¿sitio en noindex?); solo se calientan"
        echo "  las rutas clave (WARM_ROUTES)."
    fi

    i=0
    n=0
    for u in $urls; do
        i=$((i + 1))
        [ "$i" -le "$OFFSET" ] && continue
        [ "$MAX_URLS" -gt 0 ] && [ "$n" -ge "$MAX_URLS" ] && break
        n=$((n + 1))
        printf '%s\n' "$u" >> "$lista"
    done
fi

echo
if [ ! -s "$lista" ]; then
    echo "== Nada que calentar =="
    exit 0
fi

# Se piden TODAS en paralelo acotado. Cada worker es este script (`--una`), que
# imprime una línea por URL; el recuento y el resumen se hacen después, en serie.
xargs -P "$WARM_CONCURRENCY" -n 1 sh "$0" --una < "$lista" > "$resultados" || true

ok=0
fallo=0
lista_fallos=""
TAB=$(printf '\t')
while IFS="$TAB" read -r cod seg url; do
    [ -n "${url:-}" ] || continue
    if [ "$cod" = "200" ] || [ "$cod" = "301" ] || [ "$cod" = "308" ]; then
        ok=$((ok + 1))
        printf '  ok   %3s  %3ss  %s\n' "$cod" "$seg" "$url"
    else
        fallo=$((fallo + 1))
        lista_fallos="${lista_fallos}
    ${cod}  ${url}"
        printf '  FALLO %3s %3ss  %s\n' "$cod" "$seg" "$url"
    fi
done < "$resultados"

echo
echo "== Resumen: ${ok} ok, ${fallo} con error =="
if [ -n "$lista_fallos" ]; then
    echo "   Rutas con error:${lista_fallos}"
fi

# Salida 0 siempre: calentar es best-effort. Quien decide si el despliegue es
# bueno es el smoke check, que comprueba rutas concretas y sí falla.
exit 0
