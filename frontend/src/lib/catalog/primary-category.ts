import { localizedUrlSlug, urlSlugsByLocale } from "@/lib/i18n/url-slug";
import {
  pickPrimaryCategory,
  type CategoryNodeRef,
  type EntityPathCategory,
} from "@/lib/instance/entity-paths";
import { logger } from "@/lib/observability/logger";

// ============================================================================
//  Categoría principal de un producto para el marcador `{category}` de la
//  plantilla de ficha (`InstanceRegistry.entityPaths`).
//
//  Las consultas solo piden `productCategories` cuando la plantilla lo necesita;
//  sin el campo en la respuesta esto devuelve `undefined` y el producto no lleva
//  `category` (la salida es la de siempre). La regla es la de
//  `pickPrimaryCategory`: la categoría hoja; con varias hojas, la de menor id, y
//  un evento `catalog.entity_path_category_ambiguous` (una vez por producto y
//  proceso, para no inundar el log en cada render).
// ============================================================================

type RawCategoryNode = CategoryNodeRef & Record<string, unknown>;

/** Forma cruda (ya con las traducciones aplanadas: `slug_en`…). */
export interface RawProductCategories {
  productCategories?: { nodes?: RawCategoryNode[] | null } | null;
}

const reportedAmbiguous = new Set<string>();

/**
 * @param node   Nodo de producto tal como llega (con `slug` y, si se pidió, `productCategories`).
 * @param locale Idioma de la página (para `urlSlug`); sin él, solo `urlSlugs`.
 */
export function readPrimaryCategory(
  node: RawProductCategories & { slug: string },
  locale?: string,
): EntityPathCategory | null | undefined {
  const raw = node.productCategories;
  if (raw === undefined) return undefined;
  const picked = pickPrimaryCategory(raw?.nodes ?? []);
  if (!picked) return null;
  if (picked.ambiguous && !reportedAmbiguous.has(node.slug)) {
    reportedAmbiguous.add(node.slug);
    logger.warn(
      {
        event: "catalog.entity_path_category_ambiguous",
        product: node.slug,
        chosen: picked.category.slug,
        candidates: (raw?.nodes ?? []).map((category) => category.slug),
      },
      "El producto tiene varias categorías hoja: su URL usa la de menor id",
    );
  }
  const category = picked.category;
  return {
    slug: category.slug,
    ...(locale !== undefined ? { urlSlug: localizedUrlSlug(category, locale) } : {}),
    urlSlugs: urlSlugsByLocale(category),
  };
}

/** Solo para tests: vacía la memoria de avisos. */
export function resetPrimaryCategoryWarningsForTests(): void {
  reportedAmbiguous.clear();
}
