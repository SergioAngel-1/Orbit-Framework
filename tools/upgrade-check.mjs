#!/usr/bin/env node
// ============================================================================
//  Comprueba, sin aplicarlo, cómo caería una release del framework sobre una
//  instancia (docs/UPGRADE.md §3).
//
//  Uso, en la raíz del clon y con el árbol sin cambios pendientes:
//    git fetch framework --tags && node tools/upgrade-check.mjs v2.5.0
//
//  Dos informes, con la frontera de `tools/boundaries.json` (+ el
//  `boundaries.local.json` de la instancia):
//    1. Deriva: archivos del núcleo que la instancia cambió desde la última
//       release fusionada. Es aviso: cada uno chocará tarde o temprano.
//    2. Conflictos: hace el merge en una rama temporal con --no-commit, lo
//       aborta y borra la rama; el árbol queda como estaba. Por conflicto:
//       instancia → gana lo local; zona gris → a mano; núcleo o sin listar →
//       error (la instancia pisó el núcleo, o falta la ruta en el manifiesto).
//
//  Sale con 0 si todo choca donde está previsto, 1 si hay conflictos fuera de
//  lista y 2 si no pudo comprobar (ref inexistente, árbol sucio, merge que no
//  empieza).
// ============================================================================

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classify, compileRules, loadBoundaries } from "./boundaries.mjs";

/** @param {string[]} args */
function git(args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  }
  return result;
}

const lines = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function fail(message, code = 2) {
  console.error(`ERROR: ${message}`);
  process.exit(code);
}

const ref = process.argv[2];
if (!ref || ref.startsWith("-")) {
  console.error("Uso: node tools/upgrade-check.mjs <tag o ref del framework>");
  process.exit(2);
}

const root = git(["rev-parse", "--show-toplevel"]).stdout.trim();
process.chdir(root);

if (
  git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    allowFail: true,
  }).status !== 0
) {
  fail(`'${ref}' no existe (¿git fetch framework --tags?).`);
}
if (
  git(["status", "--porcelain", "--untracked-files=no"]).stdout.trim() !== ""
) {
  fail(
    "hay cambios sin commitear; commitéalos o apártalos antes de comprobar.",
  );
}

/**
 * La frontera con la que se juzga la release: la de su `tools/boundaries.json` (si una
 * release reclasifica una ruta, la instancia no debe ver como deriva lo que ya no es
 * núcleo) más el `boundaries.local.json` de la instancia, que se evalúa antes. Una ref sin
 * manifiesto usa el del árbol.
 */
function releaseBoundaries() {
  const shown = git(["show", `${ref}:tools/boundaries.json`], { allowFail: true });
  if (shown.status !== 0) return loadBoundaries(root);
  const core = compileRules(JSON.parse(shown.stdout).rules, `${ref}:tools/boundaries.json`);
  const localFile = join(root, "tools/boundaries.local.json");
  const local = existsSync(localFile)
    ? compileRules(JSON.parse(readFileSync(localFile, "utf8")).rules, "tools/boundaries.local.json")
    : [];
  return [...local, ...core];
}

const rules = releaseBoundaries();

// ── 0) Módulos solo de servidor que la release espera en la instancia ────────
// `serverOnlyModules` de la release (hoy, `frontend/src/instance/registry.server.ts`): son
// de la instancia, pero el núcleo los importa. Si faltan, el merge los trae vacíos desde la
// release (o, si la instancia los borró, no compilará); se avisa para revisarlos.
{
  const shown = git(["show", `${ref}:tools/boundaries.json`], { allowFail: true });
  const modules =
    shown.status === 0 ? (JSON.parse(shown.stdout).serverOnlyModules ?? []) : [];
  for (const module of modules) {
    if (existsSync(join(root, module.path))) continue;
    const inRelease =
      git(["cat-file", "-e", `${ref}:${module.path}`], { allowFail: true }).status === 0;
    console.log(
      inRelease
        ? `Aviso: falta ${module.path}; el merge lo trae vacío desde ${ref}. Revísalo (docs/UPGRADE.md §3.27).`
        : `Aviso: falta ${module.path} y ${ref} no lo trae: el núcleo no compilará sin él (docs/UPGRADE.md §3.27).`,
    );
  }
  const registry = join(root, "frontend/src/instance/registry.ts");
  if (modules.length > 0 && existsSync(registry) && /\bdynamic\s*:/.test(readFileSync(registry, "utf8"))) {
    console.log(
      "Aviso: frontend/src/instance/registry.ts declara proveedores dinámicos del sitemap (dynamic): " +
        "muévelos a frontend/src/instance/registry.server.ts (docs/UPGRADE.md §3.27).",
    );
  }
}

// ── 1) Deriva respecto de la base común ──────────────────────────────────────
const base = git(["merge-base", "HEAD", ref], {
  allowFail: true,
}).stdout.trim();
if (base) {
  const changed = lines(git(["diff", "--name-only", base, "HEAD"]).stdout);
  const drift = changed.filter((path) => classify(path, rules) === "core");
  if (drift.length > 0) {
    console.log(
      `Aviso: ${drift.length} archivo(s) del núcleo cambiados en la instancia desde ${base.slice(0, 7)}:`,
    );
    for (const path of drift)
      console.log(`  núcleo editado:            ${path}`);
    console.log(
      "  (muévelos a una ruta de instancia o propón el cambio al framework)",
    );
  }
}

// ── 2) Merge de prueba ───────────────────────────────────────────────────────
const original =
  git(["symbolic-ref", "--short", "-q", "HEAD"], {
    allowFail: true,
  }).stdout.trim() || git(["rev-parse", "HEAD"]).stdout.trim();
const tempBranch = `upgrade-check-${process.pid}`;

function cleanup() {
  git(["merge", "--abort"], { allowFail: true });
  if (git(["switch", "-q", original], { allowFail: true }).status !== 0) {
    git(["checkout", "-q", original], { allowFail: true });
  }
  git(["branch", "-q", "-D", tempBranch], { allowFail: true });
}

let outside = 0;
let conflicts = [];
try {
  git(["switch", "-q", "-c", tempBranch]);
  const merge = git(["merge", "--no-commit", "--no-ff", ref], {
    allowFail: true,
  });
  // Un merge con conflictos deja MERGE_HEAD; si falla sin dejarlo, ni siquiera
  // empezó (p. ej. un archivo sin versionar que la release pisaría). Eso no es
  // «sin conflictos»: se falla cerrado.
  const mergeHead = git([
    "rev-parse",
    "--git-path",
    "MERGE_HEAD",
  ]).stdout.trim();
  if (merge.status !== 0 && !existsSync(mergeHead)) {
    cleanup();
    fail(`el merge de ${ref} no pudo empezar:\n${merge.stdout}${merge.stderr}`);
  }
  conflicts = lines(git(["diff", "--name-only", "--diff-filter=U"]).stdout);
} finally {
  cleanup();
}

const LABELS = {
  instance: "instancia (gana lo local): ",
  gray: "zona gris (a mano):        ",
  core: "NÚCLEO EDITADO:            ",
  unlisted: "FUERA DE LISTA:            ",
};
for (const path of conflicts) {
  const owner = classify(path, rules);
  console.log(`${LABELS[owner]}${path}`);
  if (owner === "core" || owner === "unlisted") outside++;
}

if (conflicts.length === 0) console.log(`Sin conflictos al traer ${ref}.`);
if (outside > 0) {
  fail(
    `${outside} conflicto(s) fuera de la zona gris y de las rutas de instancia. ` +
      "Si es una ruta propia de tu instancia, decláralo en tools/boundaries.local.json.",
    1,
  );
}
console.log(`OK: traer ${ref} solo choca donde está previsto.`);
