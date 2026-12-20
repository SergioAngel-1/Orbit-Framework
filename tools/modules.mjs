#!/usr/bin/env node
// ============================================================================
//  tools/modules.mjs — Qué plugins de módulo del framework lleva esta instancia EN DISCO.
//
//  La elección es la clave `modules` de backend/scripts/instance.config.json, la misma que
//  `wp hwe setup` usa para activar los módulos y para ocultar en WordPress los que no se
//  eligen (`Modules::selection()`). Esta herramienta hace que además falten del árbol de
//  trabajo: cada módulo no elegido queda solo con su README.md, mediante sparse-checkout.
//
//  Por qué sparse-checkout y no borrar las carpetas: los ficheros siguen en el índice, así
//  que `git merge vX.Y.Z` (docs/UPGRADE.md §3) actualiza los elegidos como siempre y los
//  excluidos en el índice sin escribirlos en disco: un módulo no elegido no vuelve con una
//  actualización ni provoca conflictos, y elegirlo más tarde lo trae al día. Es una
//  preferencia LOCAL de cada clon (no viaja con git): aplícala en cada clon de la instancia,
//  incluido el del servidor (docs/CREATE_INSTANCE.md, «Módulos»).
//
//  Uso:
//    node tools/modules.mjs status
//    node tools/modules.mjs apply [--dry-run] [--config <ruta>]
//
//  Orden seguro (lo recuerda la salida):
//    · quitar un módulo:  `wp hwe setup` primero (lo desactiva), luego `apply`;
//    · añadir un módulo:  `apply` primero (trae los ficheros), luego `wp hwe setup`.
//
//  No borra nada que no esté en git: se niega si una carpeta a excluir tiene cambios locales,
//  si un plugin que se queda exige (`Requires Plugins`) un módulo excluido, o si el repo ya
//  usa sparse-checkout para otra cosa. Sin dependencias: Node ≥ 20.
// ============================================================================

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  PLUGINS_DIR,
  brokenDependencies,
  computePlan,
  coreModules,
  excludedFromPatterns,
  isOwnPatternSet,
  readSelection,
  sparsePatterns,
} from "./modules/plan.mjs";

const USAGE = `Uso: node tools/modules.mjs <status|apply> [opciones]

  status            Módulos del framework: elegidos en \`modules\`, presentes en disco.
  apply             Deja en disco solo los elegidos (los demás, con su README.md).
  --dry-run         Con apply: dice lo que haría sin tocar nada.
  --config RUTA     Config de la instancia (por defecto backend/scripts/instance.config.json).
  -h, --help        Esta ayuda.`;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function die(message, code = 1) {
  console.error(`modules: ${message}`);
  process.exit(code);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      config: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
} catch (err) {
  console.error(USAGE);
  die(err.message, 2);
}
const { values, positionals } = parsed;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const command = positionals[0];
if (command !== "status" && command !== "apply") {
  console.error(USAGE);
  die(command ? `orden desconocida «${command}»` : "falta la orden (status o apply)", 2);
}

function git(args, opts = {}) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], ...opts });
}

try {
  if (git(["rev-parse", "--is-inside-work-tree"]).trim() !== "true") throw new Error();
} catch {
  die(`${ROOT} no es un clon de git: la herramienta necesita el historial (docs/UPGRADE.md §3.1)`);
}

const core = coreModules(git(["ls-files", "--", PLUGINS_DIR]).split("\n"));
if (core.length === 0) die(`no hay módulos del framework versionados en ${PLUGINS_DIR}`);

const configPath = path.resolve(ROOT, values.config ?? "backend/scripts/instance.config.json");
if (!existsSync(configPath)) die(`no encuentro ${path.relative(ROOT, configPath)}`);
let config;
try {
  config = JSON.parse(readFileSync(configPath, "utf8"));
} catch (err) {
  die(`${path.relative(ROOT, configPath)} no es JSON válido: ${err.message}`);
}
const selection = readSelection(config);

function sparseState() {
  let enabled = false;
  try {
    enabled = git(["config", "--bool", "core.sparseCheckout"]).trim() === "true";
  } catch {
    enabled = false;
  }
  if (!enabled) return { enabled: false, patterns: [] };
  const patterns = git(["sparse-checkout", "list"]).split("\n").filter((l) => l.trim() !== "");
  return { enabled: true, patterns };
}

const present = (id) => existsSync(path.join(ROOT, PLUGINS_DIR, `hwe-${id}`, `hwe-${id}.php`));

if (command === "status") {
  const state = sparseState();
  const selected = selection.ok ? selection.modules : null;
  console.log(`Módulos del framework (${core.length}). Elección: ${selected ? `modules = [${selected.join(", ")}]` : "sin clave `modules` (lleva todos)"}.`);
  for (const id of core) {
    const chosen = selected === null || selected.includes(id);
    console.log(`  ${chosen ? "elegido   " : "no elegido"}  ${present(id) ? "en disco    " : "fuera (README)"}  ${id}`);
  }
  if (state.enabled) {
    console.log(isOwnPatternSet(state.patterns)
      ? `sparse-checkout de esta herramienta: excluye [${excludedFromPatterns(state.patterns).join(", ")}].`
      : "sparse-checkout activo con patrones ajenos a esta herramienta.");
  }
  if (selected) {
    const { excluded } = computePlan(core, selected);
    const mismatch = core.filter((id) => present(id) === excluded.includes(id));
    if (mismatch.length > 0) console.log(`Desfasado respecto a \`modules\`: ${mismatch.join(", ")}. Ejecuta: node tools/modules.mjs apply`);
  }
  process.exit(0);
}

// ── apply ──────────────────────────────────────────────────────────────────
if (!selection.ok) die(selection.error);
const dryRun = values["dry-run"] === true;
const { chosen, excluded, foreign } = computePlan(core, selection.modules);
const state = sparseState();

if (state.enabled && !isOwnPatternSet(state.patterns)) {
  die("este clon ya usa sparse-checkout con otros patrones; no los piso. Revísalos con `git sparse-checkout list`.");
}

// Cambios locales en una carpeta que se va a excluir: git los dejaría a medias. Mejor parar.
if (excluded.length > 0) {
  const dirty = git(["status", "--porcelain", "--", ...excluded.map((id) => `${PLUGINS_DIR}/hwe-${id}`)]).trim();
  if (dirty !== "") {
    die(`hay cambios locales en módulos que se excluirían; guárdalos o descártalos antes:\n${dirty}`);
  }
}

// Plugins que se quedan (elegidos y propios de la instancia) y exigen un módulo excluido.
const headers = {};
const pluginsRoot = path.join(ROOT, PLUGINS_DIR);
const staying = [
  ...chosen.map((id) => `hwe-${id}`),
  ...(existsSync(pluginsRoot) ? readdirSync(pluginsRoot).filter((d) => d.startsWith("hwe-instance-")) : []),
];
for (const slug of staying) {
  const main = path.join(pluginsRoot, slug, `${slug}.php`);
  if (existsSync(main)) headers[slug] = readFileSync(main, "utf8");
}
const broken = brokenDependencies(headers, excluded);
if (broken.length > 0) {
  die(`no se puede excluir lo que otro plugin exige (Requires Plugins):\n${broken.map((b) => `  ${b.plugin} → hwe-${b.module}`).join("\n")}\nAñade esos módulos a \`modules\`.`);
}

const before = state.enabled ? excludedFromPatterns(state.patterns) : [];
const hide = excluded.filter((id) => !before.includes(id));
const restore = before.filter((id) => !excluded.includes(id));

console.log(`Elegidos: [${chosen.join(", ")}]${foreign.length ? ` (además, de la instancia: ${foreign.join(", ")})` : ""}.`);
console.log(`Fuera del disco: [${excluded.join(", ")}].`);
if (hide.length === 0 && restore.length === 0 && (excluded.length > 0) === state.enabled) {
  console.log("Nada que cambiar: el disco ya coincide con `modules`.");
  process.exit(0);
}
if (hide.length) console.log(`  se retiran del disco: ${hide.join(", ")}`);
if (restore.length) console.log(`  vuelven al disco: ${restore.join(", ")}`);

if (dryRun) {
  console.log(excluded.length ? `[dry-run] git sparse-checkout set --no-cone --stdin <<\n${sparsePatterns(excluded).join("\n")}` : "[dry-run] git sparse-checkout disable");
  process.exit(0);
}

if (excluded.length === 0) {
  git(["sparse-checkout", "disable"]);
} else {
  git(["sparse-checkout", "set", "--no-cone", "--stdin"], { input: sparsePatterns(excluded).join("\n") + "\n" });
}
console.log("✓ Árbol de trabajo actualizado.");
if (hide.length) {
  console.log("Recuerda: estos módulos ya deberían estar desactivados (`wp hwe setup` con la nueva `modules`). En producción, reinicia `wordpress` y `wp-cron` (OPcache).");
}
if (restore.length) {
  console.log("Siguiente paso: `wp hwe setup` para activarlos (docker compose run --rm --entrypoint wp wpcli hwe setup /scripts/instance.config.json --path=/var/www/html).");
}
