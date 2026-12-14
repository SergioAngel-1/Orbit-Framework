import { instanceRegistry } from "@/instance/registry";
import { routing } from "@/i18n/routing";
import { CORE_ROOT_SEGMENTS } from "@/lib/landings/core-segments";
import type { EntityPathTemplates, PublicPathMap } from "./types";
import { publicPathEntries, publicRootSegments } from "./public-paths";

// ============================================================================
//  Ruta pública de cada entidad del catálogo, resuelta en un solo sitio.
//
//  El núcleo sirve la ficha en `/products/<slug>` y la categoría en
//  `/categories/<slug>`. Una instancia puede declarar otra forma con marcadores en
//  `InstanceRegistry.entityPaths`:
//
//    { product: "/shop/{category}/{slug}", category: "/shop/{slug}" }
//
//  - `{slug}` (obligatorio): el tramo de URL de la entidad en el idioma
//    (`urlSlug`, o el nativo).
//  - `{category}` (solo producto): el tramo de URL de la categoría del producto
//    elegida con una regla determinista (`pickPrimaryCategory`): la categoría HOJA
//    (ninguna otra de las del producto cuelga de ella); con varias hojas, la de
//    menor `databaseId`, y la capa de datos registra la ambigüedad
//    (`catalog.entity_path_category_ambiguous`). La categoría padre no entra.
//  - Un producto sin categoría (WooCommerce siempre asigna la de por defecto, así
//    que es un caso degradado) cae a la ruta del núcleo `/products/<slug>`.
//
//  La salida es la ruta PÚBLICA sin prefijo de idioma, y es final: `publicPaths` no
//  se aplica encima (para esa entidad la plantilla manda) y la validación impide que
//  su primer tramo coincida con uno del mapa, así que `localizedPath` la deja igual.
//  El proxy no reescribe nada: la instancia sirve esas rutas con sus carpetas de
//  `app/[locale]/`. Sin plantilla, la salida es la de siempre, byte a byte.
//
//  Módulo PURO (ni servidor ni next-intl): lo usan las tarjetas del cliente, el
//  sitemap, `llms.txt`, IndexNow y los lectores de enlaces del CMS.
// ============================================================================

export type EntityKind = "product" | "category";

/** Ruta interna (carpeta del núcleo) de cada entidad. */
export const ENTITY_CORE_PREFIX: Readonly<Record<EntityKind, string>> = {
  product: "/products",
  category: "/categories",
};

const MARKERS: Readonly<Record<EntityKind, readonly string[]>> = {
  product: ["slug", "category"],
  category: ["slug"],
};

/** Una categoría ya resuelta para la plantilla de producto. */
export interface EntityPathCategory {
  /** Slug nativo. */
  slug: string;
  /** Tramo en el idioma de la página (si la capa de datos lo resolvió). */
  urlSlug?: string | null;
  /** Tramo por idioma del sitio (sitemap, hreflang). */
  urlSlugs?: Readonly<Record<string, string>>;
}

/** Lo mínimo que necesita la plantilla de una entidad. */
export interface EntityPathInput {
  slug: string;
  urlSlug?: string | null;
  urlSlugs?: Readonly<Record<string, string>>;
  /** Solo producto: su categoría principal (ver `pickPrimaryCategory`). */
  category?: EntityPathCategory | null;
}

type TemplateSegment = { literal: string } | { marker: string };

interface ParsedTemplate {
  source: string;
  segments: TemplateSegment[];
}

function templateError(kind: EntityKind, template: string, reason: string): Error {
  return new Error(`[hwe] entityPaths.${kind} («${template}»): ${reason}.`);
}

/** Parte y valida la forma de una plantilla (sin mirar colisiones). */
export function parseEntityTemplate(
  kind: EntityKind,
  template: string,
): ParsedTemplate {
  if (typeof template !== "string") {
    throw templateError(kind, String(template), "debe ser un texto");
  }
  const value = template.trim();
  if (!value.startsWith("/") || value.startsWith("//")) {
    throw templateError(kind, template, "debe empezar por una sola «/»");
  }
  if (value.endsWith("/")) {
    throw templateError(kind, template, "no puede acabar en «/»");
  }
  if (/[?#\s]/.test(value)) {
    throw templateError(kind, template, "no admite consulta, ancla ni espacios");
  }
  const segments: TemplateSegment[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(1).split("/")) {
    if (raw === "") throw templateError(kind, template, "no admite tramos vacíos");
    const marker = /^\{([a-z]+)\}$/.exec(raw);
    if (marker) {
      const name = marker[1]!;
      if (!MARKERS[kind].includes(name)) {
        throw templateError(
          kind,
          template,
          `marcador desconocido «{${name}}» (admite ${MARKERS[kind].map((m) => `{${m}}`).join(", ")})`,
        );
      }
      if (seen.has(name)) {
        throw templateError(kind, template, `el marcador «{${name}}» se repite`);
      }
      seen.add(name);
      segments.push({ marker: name });
      continue;
    }
    if (/[{}]/.test(raw)) {
      throw templateError(
        kind,
        template,
        `un marcador ocupa un tramo entero («${raw}» no vale)`,
      );
    }
    if (raw.startsWith("[")) {
      throw templateError(kind, template, "usa marcadores «{…}», no «[…]»");
    }
    segments.push({ literal: raw });
  }
  if (!seen.has("slug")) {
    throw templateError(kind, template, "falta el marcador obligatorio «{slug}»");
  }
  if (!("literal" in segments[0]!)) {
    throw templateError(
      kind,
      template,
      "el primer tramo debe ser fijo (un marcador en la raíz taparía las demás rutas)",
    );
  }
  return { source: value, segments };
}

/** ¿Es la plantilla equivalente a la ruta del núcleo (`/products/{slug}`)? */
function isCoreForm(kind: EntityKind, parsed: ParsedTemplate): boolean {
  return parsed.source === `${ENTITY_CORE_PREFIX[kind]}/{slug}`;
}

/** Opciones de la validación (sin importar routing: la llama el arranque). */
export interface ValidateEntityPathsOptions {
  locales?: readonly string[];
  /** Tramos de la raíz que ya ocupa el núcleo (`CORE_ROOT_SEGMENTS`). */
  internalRoots?: readonly string[];
  /** Mapa de rutas públicas de la instancia (sus tramos no se pueden compartir). */
  publicPaths?: PublicPathMap;
}

/**
 * Valida las plantillas y lanza un error claro si una no vale: marcador desconocido, sin
 * `{slug}`, `/api` o un idioma como primer tramo, una ruta del núcleo o de `publicPaths`
 * ocupada, o las dos plantillas indistinguibles. Sin plantillas no hace nada.
 */
export function validateEntityPaths(
  templates: EntityPathTemplates | undefined,
  options: ValidateEntityPathsOptions = {},
): void {
  if (templates === undefined || templates === null) return;
  if (typeof templates !== "object") {
    throw new Error("[hwe] entityPaths: debe ser un objeto `{ product?, category? }`.");
  }
  const { locales = [], internalRoots = [], publicPaths } = options;
  const parsed: Partial<Record<EntityKind, ParsedTemplate>> = {};
  for (const key of Object.keys(templates)) {
    if (key !== "product" && key !== "category") {
      throw new Error(
        `[hwe] entityPaths: clave desconocida «${key}» (admite product y category).`,
      );
    }
  }
  const publicRoots = new Set(publicPaths ? publicRootSegments(publicPaths) : []);
  const publicKeyRoots = new Set(
    publicPaths
      ? publicPathEntries(publicPaths).map((entry) => entry.internalSegments[0] ?? "")
      : [],
  );
  for (const kind of ["product", "category"] as const) {
    const template = templates[kind];
    if (template === undefined) continue;
    const result = parseEntityTemplate(kind, template);
    parsed[kind] = result;
    if (isCoreForm(kind, result)) continue;
    const first = (result.segments[0] as { literal: string }).literal;
    if (first === "api" || first === "_next") {
      throw templateError(
        kind,
        template,
        `no puede ocupar «/${first}» (es del BFF o de Next)`,
      );
    }
    if (locales.includes(first)) {
      throw templateError(kind, template, `no puede ocupar «/${first}» (es un idioma)`);
    }
    if (internalRoots.includes(first)) {
      throw templateError(
        kind,
        template,
        `«/${first}» es una ruta del núcleo; usa un tramo propio de la instancia`,
      );
    }
    if (publicRoots.has(first) || publicKeyRoots.has(first)) {
      throw templateError(
        kind,
        template,
        `«/${first}» ya lo usa publicPaths; para esta entidad la plantilla manda, así que no pueden compartir tramo`,
      );
    }
  }
  const product = parsed.product;
  const category = parsed.category;
  if (product && category && product.segments.length === category.segments.length) {
    const same = product.segments.every((segment, index) => {
      const other = category.segments[index]!;
      if ("literal" in segment && "literal" in other)
        return segment.literal === other.literal;
      return !("literal" in segment) && !("literal" in other);
    });
    if (same) {
      throw new Error(
        `[hwe] entityPaths: «${product.source}» y «${category.source}» no se distinguen (mismos tramos fijos y mismo número de tramos).`,
      );
    }
  }
}

// Las plantillas del registro se validan al cargar este módulo (lo importan los enlaces de
// producto, el sitemap y los lectores del CMS, así que `next build` y el arranque fallan con
// un mensaje claro en vez de emitir URLs rotas). Sin plantillas no hace nada.
validateEntityPaths(instanceRegistry.entityPaths, {
  locales: routing.locales,
  internalRoots: CORE_ROOT_SEGMENTS,
  publicPaths: instanceRegistry.publicPaths,
});

/** Plantilla activa de una entidad, o `undefined` (ruta del núcleo). */
export function entityTemplate(
  kind: EntityKind,
  templates: EntityPathTemplates | undefined = instanceRegistry.entityPaths,
): string | undefined {
  const template = templates?.[kind];
  if (template === undefined) return undefined;
  const parsed = parseEntityTemplate(kind, template);
  return isCoreForm(kind, parsed) ? undefined : parsed.source;
}

/** ¿Necesita la plantilla de producto la categoría? (la capa de datos la pide solo entonces). */
export function productTemplateNeedsCategory(
  templates: EntityPathTemplates | undefined = instanceRegistry.entityPaths,
): boolean {
  const template = entityTemplate("product", templates);
  return template !== undefined && template.includes("{category}");
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-z]+)\}/g, (_m, name: string) =>
    encodeSegment(values[name] ?? ""),
  );
}

function slugIn(
  entity: {
    slug: string;
    urlSlug?: string | null;
    urlSlugs?: Readonly<Record<string, string>>;
  },
  locale?: string,
): string {
  if (locale !== undefined) return entity.urlSlugs?.[locale] || entity.slug;
  return entity.urlSlug || entity.slug;
}

/**
 * Ruta pública de una entidad, sin prefijo de idioma.
 *
 * @param locale Con él, los tramos salen de `urlSlugs[locale]` (sitemap, hreflang); sin
 *               él, de `urlSlug` (ya resuelto al idioma de la página por la capa de datos).
 */
export function entityPath(
  kind: EntityKind,
  entity: EntityPathInput,
  options: { locale?: string; templates?: EntityPathTemplates } = {},
): string {
  const { locale } = options;
  const templates =
    "templates" in options ? options.templates : instanceRegistry.entityPaths;
  const slug = slugIn(entity, locale);
  const template = entityTemplate(kind, templates);
  if (template === undefined) {
    return `${ENTITY_CORE_PREFIX[kind]}/${encodeSegment(slug)}`;
  }
  const values: Record<string, string> = { slug };
  if (template.includes("{category}")) {
    if (!entity.category) {
      // Sin categoría (caso degradado): la ruta del núcleo, nunca una URL con un hueco.
      return `${ENTITY_CORE_PREFIX[kind]}/${encodeSegment(slug)}`;
    }
    values.category = slugIn(entity.category, locale);
  }
  return fill(template, values);
}

/**
 * Ruta de la entidad en cada idioma de `locales` (los `paths` de `AlternatesOptions` y del
 * sitemap). Con la ruta del núcleo es lo mismo que `entityPaths(prefijo, urlSlugs)`.
 */
export function entityPathsByLocale(
  kind: EntityKind,
  entity: EntityPathInput,
  locales: readonly string[] = Object.keys(entity.urlSlugs ?? {}),
  templates: EntityPathTemplates | undefined = instanceRegistry.entityPaths,
): Record<string, string> {
  return Object.fromEntries(
    locales.map((locale) => [locale, entityPath(kind, entity, { locale, templates })]),
  );
}

/** Lo que una ruta revela de una entidad: su slug (y la categoría, si la plantilla la lleva). */
export interface EntityPathMatch {
  slug: string;
  category?: string;
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Reconoce la ruta de la plantilla de `kind` en los tramos de un pathname (ya sin prefijo de
 * idioma). Exacto: una ruta que cuelga de la ficha no es la ficha. `null` sin plantilla o si
 * no casa. No reconoce la ruta del núcleo: eso lo siguen haciendo los lectores.
 */
export function matchEntityPath(
  kind: EntityKind,
  segments: readonly string[],
  templates: EntityPathTemplates | undefined = instanceRegistry.entityPaths,
): EntityPathMatch | null {
  const template = entityTemplate(kind, templates);
  if (template === undefined) return null;
  const parsed = parseEntityTemplate(kind, template).segments;
  if (parsed.length !== segments.length) return null;
  const values: Record<string, string> = {};
  for (let index = 0; index < parsed.length; index += 1) {
    const expected = parsed[index]!;
    const actual = segments[index]!;
    if ("literal" in expected) {
      if (expected.literal !== actual) return null;
      continue;
    }
    if (!actual) return null;
    const decoded = decode(actual);
    if (decoded === null) return null;
    values[expected.marker] = decoded;
  }
  return {
    slug: values.slug!,
    ...(values.category !== undefined ? { category: values.category } : {}),
  };
}

/** Primeros tramos que ocupan las plantillas (para reservarlos frente a las landings). */
export function entityRootSegments(
  templates: EntityPathTemplates | undefined = instanceRegistry.entityPaths,
): string[] {
  const roots = new Set<string>();
  for (const kind of ["product", "category"] as const) {
    const template = entityTemplate(kind, templates);
    if (template === undefined) continue;
    const first = template.slice(1).split("/")[0];
    if (first) roots.add(first);
  }
  return [...roots];
}

/** Una categoría de un producto con su padre (lo que pide la capa de datos). */
export interface CategoryNodeRef {
  databaseId: number;
  slug: string;
  parentDatabaseId?: number | null;
}

/**
 * Categoría principal de un producto para `{category}`: la HOJA (ninguna otra de las del
 * producto cuelga de ella). Con varias hojas, la de menor `databaseId` y `ambiguous: true`
 * (quien llama lo registra). `null` si el producto no tiene categorías.
 */
export function pickPrimaryCategory<T extends CategoryNodeRef>(
  categories: readonly T[],
): { category: T; ambiguous: boolean } | null {
  const valid = categories.filter(
    (category) => category && typeof category.slug === "string" && category.slug !== "",
  );
  if (valid.length === 0) return null;
  const parents = new Set(
    valid
      .map((category) => category.parentDatabaseId)
      .filter((id): id is number => typeof id === "number" && id > 0),
  );
  const leaves = valid
    .filter((category) => !parents.has(category.databaseId))
    .sort((a, b) => a.databaseId - b.databaseId);
  // Un ciclo de datos (imposible en WordPress) dejaría sin hojas: se elige entre todas.
  const pool =
    leaves.length > 0 ? leaves : [...valid].sort((a, b) => a.databaseId - b.databaseId);
  return { category: pool[0]!, ambiguous: pool.length > 1 };
}
