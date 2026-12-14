import { entityPath, type EntityPathCategory } from "@/lib/instance/entity-paths";

// ============================================================================
//  Rutas de una ficha de producto y de una categoría.
//
//  `urlSlug` lo resuelven al idioma de la página las lecturas de
//  `lib/catalog/products.ts` (slug traducido en un idioma secundario, si lo hay);
//  sin él se usa el slug nativo, que la ficha redirige (308) al del idioma.
//
//  Sin `InstanceRegistry.entityPaths`, `/products/<slug>` y `/categories/<slug>`
//  de siempre. Con una plantilla, la ruta pública que declare la instancia (ver
//  `lib/instance/entity-paths.ts`; la de producto puede llevar su categoría).
//
//  Módulo PURO: lo usan tarjetas de cliente y vistas de servidor.
// ============================================================================

interface Sluggable {
  slug: string;
  urlSlug?: string | null;
}

interface ProductSluggable extends Sluggable {
  /** Categoría principal (la rellena la capa de datos si la plantilla la necesita). */
  category?: EntityPathCategory | null;
}

export function productHref(product: ProductSluggable): string {
  return entityPath("product", product);
}

export function categoryHref(category: Sluggable): string {
  return entityPath("category", category);
}
