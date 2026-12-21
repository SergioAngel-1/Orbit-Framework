import "server-only";
import { unstable_cache } from "next/cache";
import { instanceServerRegistry } from "@/instance/registry.server";
import { routing } from "@/i18n/routing";
import { logger } from "@/lib/observability/logger";
import { normalizePage, normalizeRoute, warnInvalid } from "./sitemap";
import type {
  InstanceSitemapDynamicEntry,
  InstanceSitemapProvider,
  InstanceSitemapSegment,
  SitemapChangeFrequency,
} from "./types";

// ============================================================================
//  Entradas DINÁMICAS del sitemap de la instancia (contrato 2.10).
//
//  `InstanceRegistry.sitemap.pages` son datos fijos: una ficha nueva del CMS no
//  se anunciaba hasta el siguiente build (o un script que reescribiera un JSON
//  antes de él). Un proveedor (`sitemap.dynamic`) calcula sus entradas al pedirse
//  el segmento:
//
//  - el resultado se guarda en la caché de datos de Next con las `tags` y el
//    `revalidate` del proveedor: el mismo webhook que refresca las fichas
//    refresca el sitemap, y pedirlo no golpea el CMS cada vez;
//  - un proveedor que lanza, devuelve algo que no es una lista o tarda más de
//    `PROVIDER_TIMEOUT_MS` se omite con un evento en el log; el resto del sitemap
//    sale igual (el contenido falla de forma suave, como `resolveInstanceSitemap`);
//  - cada entrada se valida como una página propia, más idiomas, rutas por idioma
//    y fecha; una mal formada se descarta con su evento.
//
//  Los proveedores vienen del registro de SERVIDOR de la instancia
//  (`src/instance/registry.server.ts`), no de `InstanceRegistry`: leen el CMS con
//  código `server-only` y el registro normal acaba en el bundle del cliente.
//
//  Módulo con los proveedores inyectables: los tests no dependen del registro real.
// ============================================================================

/** Tope de espera por proveedor: un CMS lento no debe dejar colgado al crawler. */
export const PROVIDER_TIMEOUT_MS = 10_000;

const DEFAULT_REVALIDATE = 300;
const DEFAULT_SEGMENT: InstanceSitemapSegment = "catalogo";
const SEGMENTS: readonly InstanceSitemapSegment[] = ["paginas", "catalogo", "blog"];

/** Una entrada dinámica ya validada, lista para `entries.ts`. */
export interface DynamicSitemapEntry {
  path: string;
  changeFrequency: SitemapChangeFrequency;
  priority: number;
  locales?: string[];
  paths?: Record<string, string>;
  lastModified?: Date;
}

/** Envuelve la carga en la caché de datos (inyectable en los tests). */
export type CacheWrapper = (
  load: () => Promise<unknown>,
  key: string[],
  options: { tags: string[]; revalidate: number },
) => () => Promise<unknown>;

const nextCache: CacheWrapper = (load, key, options) =>
  unstable_cache(load, key, options);

function providerFailed(id: string, reason: string, err?: unknown): void {
  logger.error(
    {
      event: "instance.sitemap.provider_failed",
      provider: id,
      reason,
      ...(err === undefined
        ? {}
        : { err: err instanceof Error ? err.message : String(err) }),
    },
    "sitemap: proveedor dinámico de la instancia omitido",
  );
}

/** Valida el proveedor; devuelve sus ajustes resueltos o `null` (con su evento). */
function resolveProvider(
  provider: unknown,
  seen: Set<string>,
): {
  id: string;
  segment: InstanceSitemapSegment;
  tags: string[];
  revalidate: number;
  load: () => Promise<unknown>;
} | null {
  if (typeof provider !== "object" || provider === null) {
    warnInvalid("proveedor: no es un objeto", provider);
    return null;
  }
  const raw = provider as Partial<InstanceSitemapProvider>;
  if (typeof raw.id !== "string" || !/^[a-z0-9-]+$/.test(raw.id) || seen.has(raw.id)) {
    warnInvalid("proveedor: `id` ausente, inválido o repetido", raw.id);
    return null;
  }
  if (typeof raw.load !== "function") {
    warnInvalid("proveedor: `load` no es una función", raw.id);
    return null;
  }
  const segment = raw.segment ?? DEFAULT_SEGMENT;
  if (!SEGMENTS.includes(segment)) {
    warnInvalid("proveedor: segmento desconocido", raw.id);
    return null;
  }
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter(
        (tag): tag is string => typeof tag === "string" && tag.trim() !== "",
      )
    : [];
  if (tags.length === 0) {
    warnInvalid("proveedor: necesita al menos una etiqueta ISR en `tags`", raw.id);
    return null;
  }
  const revalidate = raw.revalidate ?? DEFAULT_REVALIDATE;
  if (
    typeof revalidate !== "number" ||
    !Number.isInteger(revalidate) ||
    revalidate <= 0
  ) {
    warnInvalid("proveedor: `revalidate` debe ser un entero de segundos > 0", raw.id);
    return null;
  }
  seen.add(raw.id);
  return { id: raw.id, segment, tags, revalidate, load: raw.load };
}

/** Valida una entrada; `null` (con su evento) si no sirve. */
function normalizeEntry(entry: unknown): DynamicSitemapEntry | null {
  const page = normalizePage(entry);
  if (page === null) return null;
  const raw = entry as InstanceSitemapDynamicEntry;
  const result: DynamicSitemapEntry = { ...page };

  if (raw.locales !== undefined) {
    if (
      !Array.isArray(raw.locales) ||
      raw.locales.some((locale) => !routing.locales.includes(locale as never)) ||
      !raw.locales.includes(routing.defaultLocale)
    ) {
      warnInvalid(
        "entrada dinámica: `locales` debe ser una lista de idiomas del sitio con el idioma por defecto",
        entry,
      );
      return null;
    }
    result.locales = [...raw.locales];
  }

  if (raw.paths !== undefined) {
    if (
      typeof raw.paths !== "object" ||
      raw.paths === null ||
      Array.isArray(raw.paths)
    ) {
      warnInvalid("entrada dinámica: `paths` debe ser un objeto idioma → ruta", entry);
      return null;
    }
    const paths: Record<string, string> = {};
    for (const [locale, value] of Object.entries(raw.paths)) {
      const route = normalizeRoute(value, "entrada dinámica (ruta por idioma)", false);
      if (
        !routing.locales.includes(locale as never) ||
        route === null ||
        route === "/"
      ) {
        warnInvalid("entrada dinámica: ruta por idioma inválida", entry);
        return null;
      }
      paths[locale] = route;
    }
    result.paths = paths;
  }

  if (raw.lastModified !== undefined) {
    const date =
      typeof raw.lastModified === "string" ? new Date(raw.lastModified) : null;
    if (date === null || Number.isNaN(date.getTime())) {
      warnInvalid("entrada dinámica: `lastModified` no es una fecha ISO", entry);
      return null;
    }
    result.lastModified = date;
  }
  return result;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`sin respuesta en ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Entradas dinámicas de la instancia para un segmento. Nunca lanza: un proveedor que falla
 * se omite (evento `instance.sitemap.provider_failed`) y los demás siguen.
 */
export async function resolveDynamicSitemapEntries(
  segment: InstanceSitemapSegment,
  providers: readonly InstanceSitemapProvider[] | undefined = instanceServerRegistry
    .sitemap?.dynamic,
  cache: CacheWrapper = nextCache,
  timeoutMs: number = PROVIDER_TIMEOUT_MS,
): Promise<DynamicSitemapEntry[]> {
  if (providers === undefined || providers === null) return [];
  if (!Array.isArray(providers)) {
    warnInvalid(
      "instanceServerRegistry.sitemap.dynamic: el campo debe ser una lista",
      providers,
    );
    return [];
  }
  const seen = new Set<string>();
  const resolved = providers
    .map((provider) => resolveProvider(provider, seen))
    .filter((provider) => provider !== null && provider.segment === segment);

  const batches = await Promise.all(
    resolved.map(async (provider) => {
      if (provider === null) return [];
      let raw: unknown;
      try {
        const cached = cache(
          async () => provider.load(),
          ["hwe-instance-sitemap", provider.id],
          { tags: provider.tags, revalidate: provider.revalidate },
        );
        raw = await withTimeout(cached(), timeoutMs);
      } catch (err) {
        providerFailed(provider.id, "error", err);
        return [];
      }
      if (!Array.isArray(raw)) {
        providerFailed(provider.id, "no devolvió una lista");
        return [];
      }
      return raw
        .map((entry) => normalizeEntry(entry))
        .filter((entry): entry is DynamicSitemapEntry => entry !== null);
    }),
  );
  return batches.flat();
}
