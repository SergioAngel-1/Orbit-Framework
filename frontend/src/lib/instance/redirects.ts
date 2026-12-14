import { instanceRegistry } from "@/instance/registry";
import type { GoneResponse, InstanceRedirect } from "./types";

// ============================================================================
//  Redirecciones 301 de la instancia (migración desde una web anterior),
//  declaradas SOLO con datos en `InstanceRegistry.redirects`.
//
//  Una tienda que sustituye a otra hereda sus URLs indexadas y enlazadas: sin
//  un 301 a la nueva, cada una se convierte en un 404 y pierde lo que había
//  ganado. Las aplica el proxy ANTES de next-intl, así que `from` es la ruta
//  PÚBLICA tal como llega (con su prefijo de idioma si lo tenía) y `to` la URL
//  final, relativa al sitio o absoluta.
//
//  - Exacta: `{ from: "/tienda/vela-roja", to: "/products/vela-roja" }`.
//  - Prefijo: `{ from: "/producto/*", to: "/products/*" }` — el resto de la ruta
//    se copia en el `*` del destino (o se descarta si el destino no lo lleva).
//  - La consulta (`?…`) de la petición se conserva si el destino no trae la suya.
//  - Retirada: `{ from: "/catalogo-viejo/*", gone: true }` — responde 410 con
//    `noindex` y la página mínima de `InstanceRegistry.goneResponse` (`buildGoneHtml`).
//  - La barra final no cuenta: `/producto/x/` casa con la regla de `/producto/x` y el
//    proxy responde en UN salto (ver `proxy.ts`, «barra final»).
//
//  Módulo PURO y apto para edge (lo importa `proxy.ts`): ni `server-only` ni
//  logger. Una entrada inválida se descarta con un aviso en consola y el resto
//  sigue funcionando; `compileRedirects(map, { strict: true })` lanza en su
//  lugar, y es lo que usa el test de contrato para que CI falle con un dato malo.
// ============================================================================

/** Rutas que nunca se redirigen: internas de Next y el BFF. */
const RESERVED_PREFIXES = ["/api", "/_next"];

/** Tope de reglas: el proxy las recorre en cada petición de página. */
export const MAX_INSTANCE_REDIRECTS = 2000;

export interface CompiledRedirects {
  exact: Map<string, CompiledRule>;
  /** Prefijos, del más largo al más corto (el más específico manda). */
  prefixes: CompiledRule[];
}

interface CompiledRule {
  from: string;
  /** Vacío en una regla `gone`. */
  to: string;
  status: 301 | 302 | 410;
}

/** `/a/b/` → `/a/b`; la raíz se queda en `/`. */
function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function isAbsoluteHttp(url: string): boolean {
  return /^https?:\/\/[^\s/]+/i.test(url);
}

function invalid(strict: boolean, reason: string, entry: unknown): void {
  if (strict) throw new Error(`redirects: ${reason} (${JSON.stringify(entry)})`);
  console.warn(JSON.stringify({ event: "instance.redirect_invalid", reason, entry }));
}

/** Valida y prepara las reglas. Sin mapa, ninguna. */
export function compileRedirects(
  map: readonly InstanceRedirect[] | undefined = instanceRegistry.redirects,
  options: { strict?: boolean } = {},
): CompiledRedirects {
  const strict = options.strict ?? false;
  const compiled: CompiledRedirects = { exact: new Map(), prefixes: [] };
  if (map === undefined || map === null) return compiled;
  if (!Array.isArray(map)) {
    invalid(strict, "el campo debe ser una lista", map);
    return compiled;
  }
  if (map.length > MAX_INSTANCE_REDIRECTS) {
    invalid(strict, `más de ${MAX_INSTANCE_REDIRECTS} reglas`, map.length);
  }

  for (const entry of map.slice(0, MAX_INSTANCE_REDIRECTS)) {
    const rawFrom = typeof entry?.from === "string" ? entry.from.trim() : "";
    const to = typeof entry?.to === "string" ? entry.to.trim() : "";
    const gone = (entry as { gone?: unknown } | null)?.gone;
    if (gone !== undefined && typeof gone !== "boolean") {
      invalid(strict, "`gone` debe ser true o false", entry);
      continue;
    }
    if (!rawFrom.startsWith("/") || rawFrom.startsWith("//")) {
      invalid(strict, "`from` debe ser una ruta que empiece por /", entry);
      continue;
    }
    if (/[?#]/.test(rawFrom)) {
      invalid(strict, "`from` es solo la ruta, sin consulta ni ancla", entry);
      continue;
    }
    const isPrefix = rawFrom.endsWith("/*");
    const from = trimSlash(isPrefix ? rawFrom.slice(0, -2) : rawFrom) || "/";
    if (isPrefix && from === "/") {
      invalid(strict, "un prefijo no puede ser la raíz", entry);
      continue;
    }
    if (RESERVED_PREFIXES.some((p) => from === p || from.startsWith(`${p}/`))) {
      invalid(strict, "`from` no puede ser una ruta interna (/api, /_next)", entry);
      continue;
    }
    if (gone === true) {
      if (entry.to !== undefined || entry.permanent !== undefined) {
        invalid(strict, "una regla `gone` no lleva `to` ni `permanent`", entry);
        continue;
      }
      const rule: CompiledRule = { from, to: "", status: 410 };
      if (isPrefix) {
        compiled.prefixes.push(rule);
      } else if (compiled.exact.has(from)) {
        invalid(strict, "`from` repetido (manda la primera)", entry);
      } else {
        compiled.exact.set(from, rule);
      }
      continue;
    }
    if (!(to.startsWith("/") && !to.startsWith("//")) && !isAbsoluteHttp(to)) {
      invalid(strict, "`to` debe ser una ruta del sitio o una URL http(s)", entry);
      continue;
    }
    // Bucle: el destino vuelve a caer en la propia regla.
    const toPath = trimSlash(to.split(/[?#]/)[0].replace(/\/\*$/, "")) || "/";
    const loops =
      !isAbsoluteHttp(to) &&
      (toPath === from || (isPrefix && toPath.startsWith(`${from}/`)));
    if (loops) {
      invalid(strict, "el destino vuelve a caer en `from` (bucle)", entry);
      continue;
    }
    const rule: CompiledRule = {
      from,
      to,
      status: entry.permanent === false ? 302 : 301,
    };
    if (isPrefix) {
      compiled.prefixes.push(rule);
    } else if (compiled.exact.has(from)) {
      invalid(strict, "`from` repetido (manda la primera)", entry);
    } else {
      compiled.exact.set(from, rule);
    }
  }
  compiled.prefixes.sort((a, b) => b.from.length - a.from.length);
  return compiled;
}

export type RedirectMatch =
  | {
      /** Destino relativo al sitio o absoluto, con la consulta ya resuelta. */
      location: string;
      status: 301 | 302;
    }
  | {
      /** Ruta retirada: 410 con la página de `buildGoneHtml`. */
      location: null;
      status: 410;
    };

/**
 * Destino de una petición, o `null` si ninguna regla la cubre. `pathname` es la ruta
 * PÚBLICA tal como llega; `search` la consulta (con su `?`, o vacía).
 */
export function matchRedirect(
  pathname: string,
  search: string,
  rules: CompiledRedirects,
): RedirectMatch | null {
  if (rules.exact.size === 0 && rules.prefixes.length === 0) return null;
  let path = pathname;
  try {
    path = decodeURI(pathname);
  } catch {
    // Una ruta mal codificada se compara tal cual.
  }
  path = trimSlash(path);

  let target: string | null = null;
  let status: 301 | 302 = 301;
  const exact = rules.exact.get(path);
  if (exact) {
    if (exact.status === 410) return { location: null, status: 410 };
    target = exact.to;
    status = exact.status;
  } else {
    const rule = rules.prefixes.find(
      (r) => path === r.from || path.startsWith(`${r.from}/`),
    );
    if (!rule) return null;
    if (rule.status === 410) return { location: null, status: 410 };
    const rest = path.slice(rule.from.length).replace(/^\//, "");
    target = rule.to.includes("*")
      ? rule.to.replace("*", rest).replace(/\/+$/, "") || "/"
      : rule.to;
    status = rule.status;
  }

  const hasOwnQuery = target.includes("?");
  return {
    location: hasOwnQuery || !search ? target : `${target}${search}`,
    status,
  };
}

// ── Página de una ruta retirada (410) ────────────────────────────────────────

const GONE_DEFAULTS = {
  lang: "es",
  title: "Esta página ya no existe",
  message:
    "El contenido que buscas se retiró de forma permanente. Puedes seguir desde la página de inicio.",
  links: [{ label: "Ir a la página de inicio", href: "/" }],
  colors: { background: "#ffffff", foreground: "#1f2937", link: "#1d4ed8" },
} as const;

/** Un color CSS sencillo (hex, rgb/hsl, nombre): nada que pueda cerrar la regla. */
const CSS_COLOR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)|[a-z]{3,30})$/i;
const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && CSS_COLOR.test(value.trim())
    ? value.trim()
    : fallback;
}

function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const href = value.trim();
  if (href.startsWith("/") && !href.startsWith("//") && !href.includes("\\"))
    return href;
  return isAbsoluteHttp(href) ? href : null;
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

/**
 * HTML mínimo y autocontenido de una ruta retirada (sin hojas de estilo externas, sin
 * scripts, sin componentes), con los textos, enlaces y colores de `goneResponse`. Todo lo
 * que viene del registro se escapa; un color o un enlace que no valen se ignoran.
 */
export function buildGoneHtml(
  options: GoneResponse | undefined = instanceRegistry.goneResponse,
): string {
  const lang =
    typeof options?.lang === "string" && LANG.test(options.lang)
      ? options.lang
      : GONE_DEFAULTS.lang;
  const title = text(options?.title, GONE_DEFAULTS.title);
  const message = text(options?.message, GONE_DEFAULTS.message);
  const declared = Array.isArray(options?.links)
    ? options!.links!
    : GONE_DEFAULTS.links;
  const links = declared
    .map((link) => ({ label: text(link?.label, ""), href: safeHref(link?.href) }))
    .filter(
      (link): link is { label: string; href: string } => !!link.label && !!link.href,
    );
  const background = safeColor(
    options?.colors?.background,
    GONE_DEFAULTS.colors.background,
  );
  const foreground = safeColor(
    options?.colors?.foreground,
    GONE_DEFAULTS.colors.foreground,
  );
  const link = safeColor(options?.colors?.link, GONE_DEFAULTS.colors.link);
  const items = links
    .map(
      (item) =>
        `<li><a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a></li>`,
    )
    .join("");
  return (
    `<!DOCTYPE html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>` +
    `<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;` +
    `background:${background};color:${foreground};font-family:system-ui,-apple-system,"Segoe UI",sans-serif;` +
    `line-height:1.5}main{max-width:36rem;padding:2rem}h1{font-size:1.75rem;margin:0 0 1rem}` +
    `ul{list-style:none;padding:0;margin:1.5rem 0 0}li{margin:.5rem 0}a{color:${link}}</style>` +
    `</head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>` +
    (items ? `<ul>${items}</ul>` : "") +
    `</main></body></html>`
  );
}

// ── Rutas con extensión de una web anterior en WordPress ─────────────────────

/**
 * Rutas típicas de una migración desde WordPress que llevan extensión (y que el matcher
 * general del proxy, que excluye las rutas con punto, no veía). Deben coincidir con las
 * entradas estáticas de `config.matcher` en `proxy.ts` (lo comprueba
 * `tests/unit/proxy-legacy-paths.test.ts`). Solo actúan si casan con una regla del
 * registro; si no, el proxy las deja pasar como si no hubiera entrado.
 */
const LEGACY_PLATFORM_PATH =
  /^\/(wp-login\.php|xmlrpc\.php|wp-sitemap\.xml|sitemap_index\.xml|[^/]*-sitemap[^/]*\.xml|(wp-admin|wp-content|wp-includes|wp-json)(\/.*)?)$/;

export function isLegacyPlatformPath(pathname: string): boolean {
  return LEGACY_PLATFORM_PATH.test(pathname);
}
