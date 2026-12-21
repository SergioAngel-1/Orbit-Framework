# shellcheck shell=sh
# ============================================================================
#  Firma interna BFF ↔ WordPress para los scripts de shell del núcleo.
#
#  La misma receta que `frontend/src/lib/security/internal-secret.ts` y
#  `backend/wp-content/mu-plugins/hwe-bff-secret.php` (vector fijo compartido en
#  `backend/tests/Unit/Scripts/InternalSignShellTest.php`): HMAC-SHA256, con
#  HWE_REVALIDATION_SECRET (recortado) como clave, sobre el texto canónico
#
#    HWE-HMAC-SHA256-V1 \n MÉTODO \n ruta?consulta \n hora (o -) \n sha256(cuerpo)
#    \n x-hwe-access-user:… \n x-hwe-scope:… \n x-hwe-scope-isolation:…
#    [\n x-hwe-nonce:…]   (solo con hora: hace única cada firma; WordPress acepta cada
#                          escritura firmada una sola vez)
#
#  El secreto nunca sale en una cabecera. Uso (POSIX sh, sin arrays):
#
#    . "$HERE/lib/internal-sign.sh"
#    hwe_sign POST "http://localhost/graphql" "$cuerpo" "$SECRET" || exit 1
#    curl -H "X-HWE-Timestamp: $HWE_SIGN_TS" -H "X-HWE-Content-SHA256: $HWE_SIGN_SHA" \
#         -H "X-HWE-Nonce: $HWE_SIGN_NONCE" -H "X-HWE-Internal-Signature: $HWE_SIGN_SIG" …
#
#  o `hwe_sign_header_file <fichero>` y `curl -H @<fichero>`.
#
#  Opcionales: HWE_SIGN_NOW (segundos Unix; por defecto, `date +%s`; `-` = firma
#  «sin hora», solo para lecturas), HWE_SIGN_NONCE_FIXED (solo pruebas; por defecto,
#  `openssl rand -hex 16`) y las cabeceras de confianza que también se envíen
#  (HWE_SIGN_ACCESS_USER, HWE_SIGN_SCOPE, HWE_SIGN_SCOPE_ISOLATION).
#  Requiere openssl. Devuelve 1 (sin tocar nada) si falta openssl o el secreto.
# ============================================================================

HWE_SIGN_TS=""
HWE_SIGN_SHA=""
HWE_SIGN_NONCE=""
HWE_SIGN_SIG=""

# hwe_sign <método> <url-o-ruta> <cuerpo> <secreto>
#   Deja HWE_SIGN_TS y HWE_SIGN_NONCE (vacíos en la firma sin hora), HWE_SIGN_SHA y
#   HWE_SIGN_SIG.
hwe_sign() {
	_hs_method=$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')
	# Ruta y consulta tal como las ve WordPress en REQUEST_URI: se quita esquema y host.
	_hs_path=$(printf '%s' "$2" | sed -E 's#^[A-Za-z][A-Za-z0-9+.-]*://[^/?]*##')
	case "$_hs_path" in
		/*) ;;
		*) _hs_path="/$_hs_path" ;;
	esac
	_hs_body=$3
	_hs_key=$(printf '%s' "$4" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
	if [ -z "$_hs_key" ] || ! command -v openssl >/dev/null 2>&1; then
		_hs_key=""
		return 1
	fi
	_hs_ts=${HWE_SIGN_NOW:-$(date +%s)}
	_hs_sha=$(printf '%s' "$_hs_body" | openssl dgst -sha256 | awk '{print $NF}')
	_hs_nonce=""
	_hs_nonce_line=""
	if [ "$_hs_ts" != "-" ]; then
		_hs_nonce=${HWE_SIGN_NONCE_FIXED:-$(openssl rand -hex 16)}
		_hs_nonce_line=$(printf '\nx-hwe-nonce:%s' "$_hs_nonce")
	fi
	_hs_sig=$(printf '%s\n%s\n%s\n%s\n%s\nx-hwe-access-user:%s\nx-hwe-scope:%s\nx-hwe-scope-isolation:%s%s' \
		"HWE-HMAC-SHA256-V1" "$_hs_method" "$_hs_path" "$_hs_ts" "$_hs_sha" \
		"${HWE_SIGN_ACCESS_USER:-}" "${HWE_SIGN_SCOPE:-}" "${HWE_SIGN_SCOPE_ISOLATION:-}" \
		"$_hs_nonce_line" |
		openssl dgst -sha256 -hmac "$_hs_key" | awk '{print $NF}')
	_hs_key=""
	if [ "$_hs_ts" = "-" ]; then
		HWE_SIGN_TS=""
	else
		HWE_SIGN_TS=$_hs_ts
	fi
	HWE_SIGN_SHA=$_hs_sha
	HWE_SIGN_NONCE=$_hs_nonce
	HWE_SIGN_SIG="v1=$_hs_sig"
	return 0
}

# hwe_sign_header_file <fichero> — escribe las cabeceras de la última `hwe_sign`, una por
# línea, para `curl -H @<fichero>`.
hwe_sign_header_file() {
	{
		[ -n "$HWE_SIGN_TS" ] && printf 'X-HWE-Timestamp: %s\n' "$HWE_SIGN_TS"
		printf 'X-HWE-Content-SHA256: %s\n' "$HWE_SIGN_SHA"
		[ -n "$HWE_SIGN_NONCE" ] && printf 'X-HWE-Nonce: %s\n' "$HWE_SIGN_NONCE"
		printf 'X-HWE-Internal-Signature: %s\n' "$HWE_SIGN_SIG"
	} >"$1"
}
