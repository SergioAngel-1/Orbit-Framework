// ============================================================================
//  Plan de `tools/modules.mjs`: qué carpetas de módulo lleva la instancia en disco.
//
//  Funciones puras (sin git ni sistema de ficheros) para poder probarlas solas
//  (frontend/tests/unit/modules-tool.test.ts). El CLI les pasa lo que lee de git.
//
//  La fuente de verdad es la clave `modules` de backend/scripts/instance.config.json:
//  la misma que `wp hwe setup` usa para activar y para guardar la elección. Un módulo del
//  framework que no esté en ella se excluye del árbol de trabajo con sparse-checkout: su
//  carpeta queda solo con README.md (así los montajes de docker-compose.yml, uno por
//  plugin, siguen apuntando a una carpeta que existe), y como los ficheros siguen en el
//  índice, cada merge del framework los actualiza sin conflictos y sin traerlos de vuelta.
// ============================================================================

export const PLUGINS_DIR = "backend/wp-content/plugins";

/** Raíz que marca un patrón de sparse-checkout como propio de esta herramienta. */
const INCLUDE_ALL = "/*";

/**
 * Módulos del framework a partir de los ficheros versionados (`git ls-files`): cada
 * `plugins/hwe-<id>/hwe-<id>.php` que no sea `hwe-instance-*`. Su id es el slug sin `hwe-`,
 * igual que en `Modules::CORE_IDS` de PHP.
 *
 * @param {string[]} files rutas relativas a la raíz del repo
 * @returns {string[]} ids ordenados
 */
export function coreModules(files) {
  const ids = new Set();
  const re = new RegExp(`^${PLUGINS_DIR}/hwe-([a-z0-9-]+)/hwe-\\1\\.php$`);
  for (const file of files) {
    const m = re.exec(file);
    if (m && !m[1].startsWith("instance-")) ids.add(m[1]);
  }
  return [...ids].sort();
}

/**
 * Lee la elección de `instance.config.json` ya parseado.
 *
 * @param {unknown} config
 * @returns {{ ok: true, modules: string[] } | { ok: false, error: string }}
 */
export function readSelection(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { ok: false, error: "instance.config.json no es un objeto JSON" };
  }
  if (!Object.hasOwn(config, "modules")) {
    return {
      ok: false,
      error:
        "instance.config.json no tiene la clave `modules`: sin ella no hay elección (la instancia lleva todos los módulos). Añade la lista de los que usa.",
    };
  }
  const { modules } = /** @type {{ modules: unknown }} */ (config);
  if (!Array.isArray(modules) || modules.some((m) => typeof m !== "string")) {
    return { ok: false, error: "`modules` debe ser una lista de ids de texto" };
  }
  return { ok: true, modules: [...new Set(modules)] };
}

/**
 * Lo que hay que hacer: módulos del framework que se quedan, los que se excluyen y los ids
 * de `modules` que no son del framework (los de la instancia: no se gestionan aquí).
 *
 * @param {string[]} core
 * @param {string[]} selected
 */
export function computePlan(core, selected) {
  const chosen = core.filter((id) => selected.includes(id));
  const excluded = core.filter((id) => !selected.includes(id));
  const foreign = selected.filter((id) => !core.includes(id));
  return { chosen, excluded, foreign };
}

/**
 * Patrones (modo no-cone) que dejan fuera del árbol las carpetas excluidas, salvo su README.
 *
 * @param {string[]} excluded
 * @returns {string[]}
 */
export function sparsePatterns(excluded) {
  const lines = [INCLUDE_ALL];
  for (const id of excluded) {
    lines.push(`!/${PLUGINS_DIR}/hwe-${id}/*`, `/${PLUGINS_DIR}/hwe-${id}/README.md`);
  }
  return lines;
}

/**
 * ¿Son estos patrones de sparse-checkout los que escribe esta herramienta? Si alguien usa
 * sparse-checkout para otra cosa, no se pisa.
 *
 * @param {string[]} lines
 */
export function isOwnPatternSet(lines) {
  const clean = lines.map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
  if (clean[0] !== INCLUDE_ALL) return false;
  const esc = PLUGINS_DIR.replaceAll("/", "\\/");
  const excl = new RegExp(`^!\\/${esc}\\/hwe-[a-z0-9-]+\\/\\*$`);
  const keep = new RegExp(`^\\/${esc}\\/hwe-[a-z0-9-]+\\/README\\.md$`);
  return clean.slice(1).every((l) => excl.test(l) || keep.test(l));
}

/**
 * Ids excluidos por un conjunto de patrones propio.
 *
 * @param {string[]} lines
 * @returns {string[]}
 */
export function excludedFromPatterns(lines) {
  const re = new RegExp(`^!/${PLUGINS_DIR}/hwe-([a-z0-9-]+)/\\*$`);
  return lines.map((l) => re.exec(l.trim())?.[1]).filter((id) => id !== undefined).sort();
}

/**
 * Slugs de la cabecera `Requires Plugins:` del fichero principal de un plugin.
 *
 * @param {string} source contenido PHP
 * @returns {string[]}
 */
export function requiresPlugins(source) {
  const m = /^[ \t/*#@]*Requires Plugins:(.*)$/im.exec(source);
  if (!m) return [];
  return m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Plugins que se quedan y exigen un módulo excluido: apagarlo los dejaría sin dependencia.
 *
 * @param {Record<string, string>} headers plugin que se queda → contenido de su fichero principal
 * @param {string[]} excluded
 * @returns {{ plugin: string, module: string }[]}
 */
export function brokenDependencies(headers, excluded) {
  const out = [];
  for (const [plugin, source] of Object.entries(headers)) {
    for (const slug of requiresPlugins(source)) {
      const id = slug.startsWith("hwe-") ? slug.slice(4) : null;
      if (id && excluded.includes(id)) out.push({ plugin, module: id });
    }
  }
  return out;
}
