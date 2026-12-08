// ============================================================================
//  Tiendas por host: el mapa host → ámbito y su resolución.
//
//  Una instalación puede servir varias tiendas desde el mismo frontend, cada una
//  en su host. El mapa se declara en la variable de entorno `HWE_HOSTS` (JSON) y
//  se lee en TIEMPO DE EJECUCIÓN: dar de alta una tienda no exige reconstruir la
//  imagen. Sin la variable, el mapa está APAGADO y el framework se comporta igual
//  que siempre (un solo host, ningún ámbito).
//
//  Formato:
//    {
//      "main":   ["tienda.example"],                      // hosts del ámbito principal
//      "scopes": {
//        "norte": { "hosts": ["norte.tienda.example"], "class": "store" },
//        "sur":   { "hosts": ["sur.tienda.example"],   "class": "closed" }
//      }
//    }
//
//  Clases:
//    - `store`:  tienda con su catálogo, indexable si la instancia lo activa.
//    - `closed`: tienda aislada: sin indexación, sin medición, sesión propia del
//                host y sin enlaces cruzados (`robots.txt` sin ningún `Allow`).
//
//  El ámbito de una petición se deriva SIEMPRE del `Host` con `resolveHost`, nunca
//  de una cabecera que mande el cliente: las rutas con punto (`/api/x/12.0`) no
//  pasan por el proxy, así que una cabecera puesta allí llegaría tal cual la
//  mandó el navegador.
//
//  Módulo PURO (sin Node ni Next): lo usan el proxy (edge), los Route Handlers y
//  las rutas con punto.
// ============================================================================

/** Clase de un host de tienda. */
export type HostClass = "store" | "closed";

/** Identificador de ámbito: minúsculas, dígitos y guiones; empieza por letra. */
export const SCOPE_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/** Ajustes de un ámbito de tienda. */
export interface ScopeSettings {
  /** Hosts que sirven el ámbito (el primero es el canónico). */
  hosts: string[];
  class: HostClass;
  /** Sitemap propio del ámbito (solo `store`). Por defecto, no: 404. */
  sitemap: boolean;
  /** `llms.txt` propio del ámbito (solo `store`). Por defecto, no: 404. */
  llms: boolean;
  /** Medición (analítica, compras del servidor). `closed`: siempre no. Por defecto, sí. */
  measurement: boolean;
  /**
   * El ámbito exige sesión y concesión para ver su catálogo (acceso por concesión). Sus
   * páginas se pintan con la sesión y sin caché compartida. Por defecto, no.
   */
  access: boolean;
}

/** Mapa ya validado. */
export interface HostMap {
  main: string[];
  scopes: Record<string, ScopeSettings>;
}

/** Resultado de resolver un host. */
export type HostResolution =
  /** Mapa apagado: todo es el ámbito principal, como siempre. */
  | { enabled: false; known: true; scope: null }
  /** Host fuera del mapa: 404. */
  | { enabled: true; known: false; scope: null }
  /** Host del ámbito principal. */
  | { enabled: true; known: true; scope: null }
  /** Host de una tienda. */
  | {
      enabled: true;
      known: true;
      scope: string;
      settings: ScopeSettings;
    };

/** Variable de entorno con el mapa. */
export const HOST_MAP_ENV = "HWE_HOSTS";

/**
 * Normaliza un host: minúsculas, sin puerto y sin punto final. `null` si no es un
 * nombre de host razonable.
 */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let host = raw.trim().toLowerCase();
  if (!host) return null;
  // IPv6 entre corchetes: se conserva tal cual, sin el puerto.
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end > 0 ? host.slice(0, end + 1) : null;
  }
  const colon = host.indexOf(":");
  if (colon !== -1) host = host.slice(0, colon);
  host = host.replace(/\.$/, "");
  return /^[a-z0-9.-]+$/.test(host) ? host : null;
}

/** Un problema del mapa (texto para el log y para la guarda de arranque). */
export type HostMapProblem = string;

/**
 * Valida y normaliza el mapa. Devuelve el mapa o la lista de problemas. Un mapa con
 * problemas NO se usa: el proxy falla cerrado (todo host es desconocido).
 */
export function parseHostMap(raw: string | undefined): {
  map: HostMap | null;
  problems: HostMapProblem[];
} {
  const text = (raw ?? "").trim();
  if (!text) return { map: null, problems: [] };

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { map: null, problems: [`${HOST_MAP_ENV} no es JSON válido.`] };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { map: null, problems: [`${HOST_MAP_ENV} debe ser un objeto.`] };
  }

  const problems: HostMapProblem[] = [];
  const seen = new Set<string>();
  const record = data as { main?: unknown; scopes?: unknown };

  const main = hostList(record.main, "main", problems, seen);
  if (main.length === 0)
    problems.push(`${HOST_MAP_ENV}.main necesita al menos un host.`);

  const scopes: Record<string, ScopeSettings> = {};
  if (record.scopes !== undefined) {
    if (
      typeof record.scopes !== "object" ||
      record.scopes === null ||
      Array.isArray(record.scopes)
    ) {
      problems.push(`${HOST_MAP_ENV}.scopes debe ser un objeto.`);
    } else {
      for (const [id, value] of Object.entries(
        record.scopes as Record<string, unknown>,
      )) {
        if (!SCOPE_ID_PATTERN.test(id)) {
          problems.push(
            `Ámbito «${id}»: identificador inválido (${SCOPE_ID_PATTERN}).`,
          );
          continue;
        }
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          problems.push(`Ámbito «${id}»: debe ser un objeto.`);
          continue;
        }
        const entry = value as Record<string, unknown>;
        const hosts = hostList(entry.hosts, `scopes.${id}.hosts`, problems, seen);
        if (hosts.length === 0)
          problems.push(`Ámbito «${id}»: necesita al menos un host.`);
        const hostClass = entry.class;
        if (hostClass !== "store" && hostClass !== "closed") {
          problems.push(`Ámbito «${id}»: «class» debe ser "store" o "closed".`);
          continue;
        }
        const closed = hostClass === "closed";
        scopes[id] = {
          hosts,
          class: hostClass,
          sitemap: !closed && entry.sitemap === true,
          llms: !closed && entry.llms === true,
          measurement: !closed && entry.measurement !== false,
          access: entry.access === true,
        };
      }
    }
  }

  if (problems.length > 0) return { map: null, problems };
  return { map: { main, scopes }, problems };
}

function hostList(
  value: unknown,
  label: string,
  problems: HostMapProblem[],
  seen: Set<string>,
): string[] {
  if (!Array.isArray(value)) {
    problems.push(`${HOST_MAP_ENV}.${label} debe ser una lista de hosts.`);
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    const host = typeof item === "string" ? normalizeHost(item) : null;
    if (!host || host !== (item as string).trim().toLowerCase()) {
      problems.push(
        `${HOST_MAP_ENV}.${label}: «${String(item)}» no es un host (sin esquema ni puerto).`,
      );
      continue;
    }
    if (seen.has(host)) {
      problems.push(`${HOST_MAP_ENV}: el host «${host}» aparece dos veces.`);
      continue;
    }
    seen.add(host);
    out.push(host);
  }
  return out;
}

/** Caché del mapa por texto de la variable (el entorno no cambia en caliente). */
let cached: { raw: string; map: HostMap | null; problems: HostMapProblem[] } | null =
  null;

/**
 * Mapa del entorno. `enabled` es `false` solo sin la variable; con la variable mal
 * formada, `enabled` es `true` y `map` es `null` (falla cerrada).
 */
export function hostMapFromEnv(env: Record<string, string | undefined> = process.env): {
  enabled: boolean;
  map: HostMap | null;
  problems: HostMapProblem[];
} {
  const raw = (env[HOST_MAP_ENV] ?? "").trim();
  if (!raw) return { enabled: false, map: null, problems: [] };
  if (cached && cached.raw === raw) {
    return { enabled: true, map: cached.map, problems: cached.problems };
  }
  const parsed = parseHostMap(raw);
  cached = { raw, ...parsed };
  return { enabled: true, map: parsed.map, problems: parsed.problems };
}

/** Resuelve el host de una petición contra el mapa del entorno. */
export function resolveHost(
  rawHost: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): HostResolution {
  const { enabled, map } = hostMapFromEnv(env);
  if (!enabled) return { enabled: false, known: true, scope: null };
  const host = normalizeHost(rawHost);
  if (!map || !host) return { enabled: true, known: false, scope: null };
  if (map.main.includes(host)) return { enabled: true, known: true, scope: null };
  for (const [scope, settings] of Object.entries(map.scopes)) {
    if (settings.hosts.includes(host)) {
      return { enabled: true, known: true, scope, settings };
    }
  }
  return { enabled: true, known: false, scope: null };
}

/** Ajustes de un ámbito por su id (`null` si no existe o el mapa está apagado). */
export function scopeSettings(
  scope: string | null,
  env: Record<string, string | undefined> = process.env,
): ScopeSettings | null {
  if (!scope) return null;
  const { map } = hostMapFromEnv(env);
  return map?.scopes[scope] ?? null;
}

/** ¿Es un host de clase cerrada? */
export function isClosedResolution(resolution: HostResolution): boolean {
  return resolution.scope !== null && "settings" in resolution
    ? resolution.settings.class === "closed"
    : false;
}

/** Solo para tests: olvida el mapa cacheado. */
export function resetHostMapCacheForTests(): void {
  cached = null;
}
