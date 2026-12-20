#!/usr/bin/env bash
# ============================================================================
#  modules.test.sh — Prueba de tools/modules.mjs con repositorios git temporales.
#
#  Monta un «framework» mínimo (tres módulos), clona una «instancia», aplica la
#  elección de `modules` y comprueba lo que importa: los no elegidos quedan solo con
#  su README.md, una release del framework que toca módulos (elegidos o no, y que
#  añade ficheros a uno excluido) se fusiona sin conflictos ni devolverlos al disco,
#  elegirlo después lo trae al día, y la herramienta se niega cuando borraría trabajo
#  local o dejaría a un plugin sin su dependencia.
#
#  Uso:  bash tools/tests/modules.test.sh     (sale con ≠0 si algo falla)
# ============================================================================
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

PASS=0
FAILS=0
check() {
	local desc="$1"; shift
	if "$@" >/dev/null 2>&1; then
		PASS=$((PASS + 1)); echo "  ok    $desc"
	else
		FAILS=$((FAILS + 1)); echo "  FAIL  $desc"
	fi
}
not() { ! "$@"; }

P=backend/wp-content/plugins
plugin() { # <dir> <id> [cabecera extra]
	mkdir -p "$1/$P/hwe-$2/includes"
	printf '<?php\n/**\n * Plugin Name: HWE %s\n%s */\n' "$2" "${3:-}" > "$1/$P/hwe-$2/hwe-$2.php"
	echo "v1 $2" > "$1/$P/hwe-$2/includes/Core.php"
	echo "# hwe-$2" > "$1/$P/hwe-$2/README.md"
}

echo "== Framework e instancia =="
FW="$TMP/framework"
mkdir -p "$FW/tools/modules" "$FW/backend/scripts"
cp "$REPO/tools/modules.mjs" "$FW/tools/"
cp "$REPO/tools/modules/plan.mjs" "$FW/tools/modules/"
plugin "$FW" banners
plugin "$FW" loyalty
plugin "$FW" shipping
printf 'backend/scripts/instance.config.json\n' > "$FW/.gitignore"
git -C "$FW" init -q -b main
git -C "$FW" add -A
git -C "$FW" commit -qm "framework v1"
git -C "$FW" tag v1

INST="$TMP/instancia"
git clone -q "$FW" "$INST"
cd "$INST"
mkdir -p backend/scripts
echo '{ "modules": ["shipping", "propio"] }' > backend/scripts/instance.config.json

node tools/modules.mjs apply --dry-run > "$TMP/dry.out"
check "dry-run: no cambia el disco" test -f "$P/hwe-loyalty/hwe-loyalty.php"
check "dry-run: dice qué retiraría" grep -q "se retiran del disco: banners, loyalty" "$TMP/dry.out"

node tools/modules.mjs apply > "$TMP/apply.out"
check "apply: el elegido sigue entero" test -f "$P/hwe-shipping/includes/Core.php"
check "apply: el no elegido pierde su código" bash -c "! test -e $P/hwe-loyalty/hwe-loyalty.php && ! test -e $P/hwe-loyalty/includes"
check "apply: el no elegido conserva README.md (la carpeta del montaje existe)" test -f "$P/hwe-loyalty/README.md"
check "apply: un id de la instancia no es del framework y no se toca" grep -q "de la instancia: propio" "$TMP/apply.out"
check "apply: git status limpio (no es un borrado)" test -z "$(git status --porcelain)"
check "apply: los ficheros siguen en el índice" git ls-files --error-unmatch "$P/hwe-loyalty/hwe-loyalty.php"
node tools/modules.mjs apply > "$TMP/apply2.out"
check "apply: idempotente" grep -q "Nada que cambiar" "$TMP/apply2.out"
node tools/modules.mjs status > "$TMP/status.out"
check "status: marca el no elegido fuera del disco" grep -qE "no elegido +fuera \(README\) +loyalty" "$TMP/status.out"

echo "== Actualización del framework =="
cd "$FW"
echo "v2 loyalty" > "$P/hwe-loyalty/includes/Core.php"
echo "nuevo" > "$P/hwe-loyalty/includes/Nuevo.php"
echo "v2 shipping" > "$P/hwe-shipping/includes/Core.php"
echo "# hwe-loyalty v2" > "$P/hwe-loyalty/README.md"
git add -A
git commit -qm "framework v2"
git tag v2
cd "$INST"
git fetch -q origin --tags
check "merge de la release: sin conflictos" git merge -q --no-edit v2
check "merge: el elegido se actualiza" grep -q "v2 shipping" "$P/hwe-shipping/includes/Core.php"
check "merge: el no elegido no vuelve al disco" bash -c "! test -e $P/hwe-loyalty/includes/Core.php && ! test -e $P/hwe-loyalty/includes/Nuevo.php && ! test -e $P/hwe-loyalty/hwe-loyalty.php"
check "merge: su README sí se actualiza" grep -q "v2" "$P/hwe-loyalty/README.md"
check "merge: el índice tiene la versión nueva del excluido" bash -c "git show HEAD:$P/hwe-loyalty/includes/Nuevo.php | grep -q nuevo"

echo "== Cambio de opinión: añadir un módulo =="
echo '{ "modules": ["shipping", "loyalty"] }' > backend/scripts/instance.config.json
node tools/modules.mjs apply > "$TMP/add.out"
check "añadir: vuelve al disco al día" bash -c "grep -q 'v2 loyalty' $P/hwe-loyalty/includes/Core.php && test -f $P/hwe-loyalty/includes/Nuevo.php"
check "añadir: recuerda ejecutar wp hwe setup después" grep -q "wp hwe setup" "$TMP/add.out"
echo '{ "modules": ["shipping", "loyalty", "banners"] }' > backend/scripts/instance.config.json
node tools/modules.mjs apply >/dev/null
check "todos elegidos: sparse-checkout desactivado" test "$(git config --bool core.sparseCheckout || echo false)" = false
check "todos elegidos: todo en disco" test -f "$P/hwe-banners/hwe-banners.php"

echo "== Negativas de seguridad =="
echo '{ "modules": ["shipping"] }' > backend/scripts/instance.config.json
echo "cambio local" >> "$P/hwe-loyalty/includes/Core.php"
check "cambios locales en un módulo a excluir: se niega" not node tools/modules.mjs apply
check "cambios locales: no toca el disco" grep -q "cambio local" "$P/hwe-loyalty/includes/Core.php"
git checkout -q -- "$P/hwe-loyalty/includes/Core.php"

mkdir -p "$P/hwe-instance-tienda"
printf '<?php\n/**\n * Plugin Name: Tienda\n * Requires Plugins: woocommerce, hwe-loyalty\n */\n' > "$P/hwe-instance-tienda/hwe-instance-tienda.php"
node tools/modules.mjs apply > "$TMP/dep.out" 2>&1 && dep_rc=0 || dep_rc=$?
check "Requires Plugins de un plugin propio sobre un excluido: se niega" test "$dep_rc" -ne 0
check "Requires Plugins: lo explica" grep -q "hwe-instance-tienda → hwe-loyalty" "$TMP/dep.out"
check "Requires Plugins: no toca el disco" test -f "$P/hwe-loyalty/hwe-loyalty.php"
rm -rf "$P/hwe-instance-tienda"

echo '{ "brand": {} }' > backend/scripts/instance.config.json
check "sin clave modules: se niega (no hay elección)" not node tools/modules.mjs apply

echo '{ "modules": ["shipping"] }' > backend/scripts/instance.config.json
git sparse-checkout set --no-cone '/*' '!/docs/' >/dev/null 2>&1
check "sparse-checkout ajeno: no lo pisa" not node tools/modules.mjs apply
git sparse-checkout disable >/dev/null 2>&1

echo
echo "Resultado: $PASS ok, $FAILS fallos."
[ "$FAILS" -eq 0 ]
