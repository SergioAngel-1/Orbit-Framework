import { isEntityAnnounced, type EntityIndexControls } from "@/lib/seo/entity-index";
import {
  ENTITY_CORE_PREFIX,
  entityPath,
  entityTemplate,
  type EntityKind,
  type EntityPathInput,
} from "@/lib/instance/entity-paths";
import {
  isSitemapPathExcluded,
  resolveInstanceSitemap,
  type InstanceSitemapRules,
} from "@/lib/instance/sitemap";

// ============================================================================
//  ¿Se anuncia esta entidad? Un único criterio para sitemap, `llms.txt` y los
//  índices HTML (A-Z del catálogo): la caja SEO de la entidad (`noindex` o
//  canónica ajena) Y las exclusiones de la instancia (`InstanceRegistry.sitemap.
//  exclude`, exactas o con `/*`) comparadas contra la ruta INTERNA.
//
//  Vive en `lib/` para que una instancia que reescribe una vista solo tenga que
//  llamar a esta función en vez de repetir las dos comprobaciones.
// ============================================================================

/**
 * @param path     Ruta INTERNA de la entidad, sin prefijo de idioma
 *                 (`/products/<slug-nativo>`, `/categories/<slug-nativo>`), o varias
 *                 formas de la misma (basta con que una esté excluida).
 * @param controls Caja SEO de la entidad (`seoNoindex`, `seoCanonical`).
 * @param rules    Reglas resueltas del registro; por defecto, las de la instancia.
 */
export function isPathAnnounced(
  path: string | readonly string[],
  controls: EntityIndexControls = {},
  rules: InstanceSitemapRules = resolveInstanceSitemap(),
): boolean {
  const paths = typeof path === "string" ? [path] : path;
  return (
    isEntityAnnounced(controls) &&
    !paths.some((candidate) => isSitemapPathExcluded(candidate, rules))
  );
}

/**
 * Formas de la ruta de una entidad contra las que se comparan las exclusiones: la INTERNA
 * con el slug nativo (`/products/<slug>`, la de siempre) y, si la instancia declara una
 * plantilla (`entityPaths`), también la pública con los slugs nativos
 * (`/shop/<categoría>/<slug>`), así `exclude: ["/shop/*"]` funciona.
 */
export function entityAnnouncePaths(
  kind: EntityKind,
  entity: EntityPathInput,
): string[] {
  const internal = `${ENTITY_CORE_PREFIX[kind]}/${entity.slug}`;
  if (entityTemplate(kind) === undefined) return [internal];
  let templated = entityPath(kind, {
    slug: entity.slug,
    category: entity.category ? { slug: entity.category.slug } : entity.category,
  });
  try {
    templated = decodeURI(templated);
  } catch {
    /* se compara tal cual */
  }
  return templated === internal ? [internal] : [internal, templated];
}

/** `isPathAnnounced` de una entidad del catálogo con sus dos formas de ruta. */
export function isEntityPathAnnounced(
  kind: EntityKind,
  entity: EntityPathInput & EntityIndexControls,
  rules: InstanceSitemapRules = resolveInstanceSitemap(),
): boolean {
  return isPathAnnounced(entityAnnouncePaths(kind, entity), entity, rules);
}
