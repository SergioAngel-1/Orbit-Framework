import "server-only";
import { cache } from "react";
import { routing } from "@/i18n/routing";
import { fetchLocalizedGraphQL } from "@/lib/i18n/fetch-localized";
import { isUnknownProductError } from "@/lib/catalog/unknown-product";
import {
  pickTranslated,
  secondaryLocales,
  translatedLocales,
} from "@/lib/i18n/translation";
import { localizedUrlSlug, urlSlugsByLocale } from "@/lib/i18n/url-slug";
import { readIndexControls } from "@/lib/seo/entity-index";
import { logger } from "@/lib/observability/logger";
import { readProductFields, type RawProductField } from "@/lib/catalog/product-fields";
import { membershipsCatalogEnabled } from "@/lib/memberships/catalog-flag";
import { normalizeMembershipRequirement } from "@/lib/memberships/requirements";
import {
  PRODUCTS_BY_IDS_QUERY,
  PRODUCTS_BY_IDS_QUERY_WITH_MEMBERSHIPS,
  PRODUCTS_BY_SLUGS_QUERY,
  PRODUCTS_BY_SLUGS_QUERY_WITH_MEMBERSHIPS,
  PRODUCTS_QUERY,
  PRODUCTS_QUERY_WITH_MEMBERSHIPS,
  PRODUCT_BY_SLUG_QUERY,
  PRODUCT_BY_SLUG_QUERY_WITH_MEMBERSHIPS,
  PRODUCT_SLUGS_QUERY,
  CATEGORY_BY_SLUG_QUERY,
  CATEGORY_BY_SLUG_QUERY_WITH_MEMBERSHIPS,
  CATEGORIES_QUERY,
  CATEGORIES_QUERY_WITH_MEMBERSHIPS,
} from "@/lib/woocommerce/queries";
import type {
  CatalogProduct,
  ProductDetail,
  ProductsPage,
  ProductCategory,
} from "@/types/catalog";
import { logReadFailure } from "@/lib/observability/read-failure";
import {
  readPrimaryCategory,
  type RawProductCategories,
} from "@/lib/catalog/primary-category";

const CATALOG_REVALIDATE = 300;

// ── Tipos internos (forma cruda de WooGraphQL) ───────────────────────────────

interface RawVariation {
  databaseId: number;
  price: string | null;
  regularPrice: string | null;
  salePrice: string | null;
  stockStatus: string | null;
  attributes: { nodes: { name: string; value: string }[] };
}

interface RawAttribute {
  id: string;
  name: string;
  label: string | null;
  variation: boolean | null;
  options: string[];
}

interface RawReview {
  rating: number;
  node: {
    id: string;
    content: string | null;
    date: string | null;
    author: { node: { name: string | null } | null } | null;
  };
}

interface RawProductNode extends RawProductCategories {
  id: string;
  databaseId: number;
  name: string;
  slug: string;
  type: string;
  onSale?: boolean | null;
  price?: string | null;
  regularPrice?: string | null;
  salePrice?: string | null;
  stockStatus?: string | null;
  shortDescription?: string | null;
  description?: string | null;
  image?: {
    sourceUrl: string;
    altText: string | null;
    isReferenceImage?: boolean;
  } | null;
  attributes?: { nodes: RawAttribute[] } | null;
  variations?: { nodes: RawVariation[] } | null;
  reviews?: { averageRating: number; edges: RawReview[] } | null;
  related?: { nodes: RawProductNode[] } | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  seoNoindex?: boolean | null;
  seoCanonical?: string | null;
  sku?: string | null;
  hweGtin?: string | null;
  galleryImages?: { nodes: { sourceUrl: string | null }[] } | null;
  hweFields?: RawProductField[] | null;
  /** Requisito del módulo `memberships`; el campo NO existe con el módulo apagado. */
  hweMembership?: unknown;
}

/**
 * Nodo tal como lo deja `fetchLocalizedGraphQL`: la respuesta de WooGraphQL más
 * las traducciones aplanadas (`name_en`, `short_description_en`, `slug_en`…).
 */
type Localizable<T> = T & Record<string, unknown>;

// ── Normalización ─────────────────────────────────────────────────────────────

/**
 * Producto tal como se pinta en `locale`: nombre y resumen traducidos (con caída
 * al texto nativo) y el tramo de URL del idioma. El slug nativo sigue siendo la
 * identidad (carrito, wishlist, cupones). No arrastra el texto de otros idiomas.
 */
function normalize(rawNode: RawProductNode, locale: string): CatalogProduct {
  const node = rawNode as Localizable<RawProductNode>;
  return {
    id: node.id,
    databaseId: node.databaseId,
    name: pickTranslated(node, "name", locale) ?? node.name,
    slug: node.slug,
    urlSlug: localizedUrlSlug(node, locale),
    type: node.type,
    onSale: Boolean(node.onSale),
    price: node.price ?? null,
    regularPrice: node.regularPrice ?? null,
    salePrice: node.salePrice ?? null,
    stockStatus: node.stockStatus ?? null,
    shortDescription: pickTranslated(node, "shortDescription", locale),
    image: node.image
      ? {
          sourceUrl: node.image.sourceUrl,
          altText: node.image.altText ?? "",
          ...(node.image.isReferenceImage ? { isReference: true } : {}),
        }
      : null,
    membership: normalizeMembershipRequirement(node.hweMembership),
    ...withPrimaryCategory(node, locale),
  };
}

/** `{ category }` solo si la consulta trajo las categorías (plantilla con `{category}`). */
function withPrimaryCategory(
  node: RawProductCategories & { slug: string },
  locale?: string,
): { category?: CatalogProduct["category"] } {
  const category = readPrimaryCategory(node, locale);
  return category === undefined ? {} : { category };
}

// ── Parámetros de filtro ──────────────────────────────────────────────────────

export interface ProductFilterParams {
  search?: string;
  category?: string;
  minPrice?: string;
  maxPrice?: string;
  stockStatus?: "IN_STOCK" | "OUT_OF_STOCK";
  /** "price-asc" | "price-desc" | "date-desc" | "date-asc" | "title-asc" */
  sort?: string;
  after?: string;
  first?: number;
  /** Idioma de la página: textos y tramos de URL traducidos. Por defecto, el idioma por defecto. */
  locale?: string;
  /**
   * Ids que el listado no debe traer. A diferencia de filtrar en el cliente, las páginas salen
   * completas. No es una barrera de acceso: esos productos siguen siendo públicos por su URL.
   */
  exclude?: readonly number[];
}

/** Precio del filtro (llega como texto de la URL) → número, o `undefined` si no vale. */
function priceVariable(raw?: string): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseSortVariables(sort?: string) {
  switch (sort) {
    case "price-asc":
      return { orderbyField: "PRICE", orderbyOrder: "ASC" };
    case "price-desc":
      return { orderbyField: "PRICE", orderbyOrder: "DESC" };
    case "date-asc":
      return { orderbyField: "DATE", orderbyOrder: "ASC" };
    case "title-asc":
      // `ProductsOrderByEnum` no tiene `TITLE`: el nombre del producto es `NAME`.
      return { orderbyField: "NAME", orderbyOrder: "ASC" };
    default:
      return { orderbyField: "DATE", orderbyOrder: "DESC" };
  }
}

// ── Funciones públicas ─────────────────────────────────────────────────────────

export async function getProducts(
  options: ProductFilterParams = {},
): Promise<ProductsPage> {
  const { orderbyField, orderbyOrder } = parseSortVariables(options.sort);
  const locale = options.locale ?? routing.defaultLocale;
  const document = (await membershipsCatalogEnabled())
    ? PRODUCTS_QUERY_WITH_MEMBERSHIPS
    : PRODUCTS_QUERY;
  const data = await fetchLocalizedGraphQL<{
    products: {
      pageInfo: ProductsPage["pageInfo"];
      nodes: Localizable<RawProductNode>[];
    };
  }>(document, locale, {
    variables: {
      first: options.first ?? 12,
      after: options.after,
      search: options.search,
      category: options.category,
      minPrice: priceVariable(options.minPrice),
      maxPrice: priceVariable(options.maxPrice),
      stockStatus: options.stockStatus ? [options.stockStatus] : undefined,
      exclude: options.exclude?.length ? [...options.exclude] : undefined,
      orderbyField,
      orderbyOrder,
    },
    revalidate: CATALOG_REVALIDATE,
    tags: ["products"],
  });

  return {
    products: data.products.nodes.map((node) => normalize(node, locale)),
    pageInfo: data.products.pageInfo,
  };
}

/**
 * Productos publicados por id, en el MISMO orden que `ids` (WooGraphQL no lo
 * garantiza). Los que no existan o no estén publicados se omiten.
 */
export async function getProductsByIds(
  ids: readonly number[],
  locale: string = routing.defaultLocale,
): Promise<CatalogProduct[]> {
  if (ids.length === 0) return [];
  const document = (await membershipsCatalogEnabled())
    ? PRODUCTS_BY_IDS_QUERY_WITH_MEMBERSHIPS
    : PRODUCTS_BY_IDS_QUERY;
  const data = await fetchLocalizedGraphQL<{
    products: { nodes: Localizable<RawProductNode>[] };
  }>(document, locale, {
    variables: { ids: [...ids], first: ids.length },
    revalidate: CATALOG_REVALIDATE,
    tags: ["products"],
  });
  const byId = new Map(
    (data.products?.nodes ?? []).map((node) => [
      node.databaseId,
      normalize(node, locale),
    ]),
  );
  return ids.flatMap((id) => {
    const product = byId.get(id);
    return product ? [product] : [];
  });
}

/**
 * Productos publicados por slug, en el MISMO orden que `slugs` (WooGraphQL no lo
 * garantiza). Los que no existan o no estén publicados se omiten.
 */
export async function getProductsBySlugs(
  slugs: readonly string[],
  locale: string = routing.defaultLocale,
): Promise<CatalogProduct[]> {
  if (slugs.length === 0) return [];
  const document = (await membershipsCatalogEnabled())
    ? PRODUCTS_BY_SLUGS_QUERY_WITH_MEMBERSHIPS
    : PRODUCTS_BY_SLUGS_QUERY;
  const data = await fetchLocalizedGraphQL<{
    products?: { nodes: Localizable<RawProductNode>[] };
  }>(document, locale, {
    variables: { slugs: [...slugs], first: slugs.length },
    revalidate: CATALOG_REVALIDATE,
    tags: ["products"],
  });
  const bySlug = new Map(
    (data.products?.nodes ?? []).map((node) => [node.slug, normalize(node, locale)]),
  );
  return slugs.flatMap((slug) => {
    const product = bySlug.get(slug);
    return product ? [product] : [];
  });
}

/**
 * Una ficha por su slug NATIVO, en `locale`. Pide las traducciones de TODOS los
 * idiomas del sitio (no solo la del idioma de la página): la ficha declara el
 * hreflang y la canónica de cada uno, y la misma query sirve a cualquier idioma.
 *
 * Null si la ficha no existe. WooGraphQL no devuelve `product: null` ante un slug
 * desconocido: lanza un `UserError` («No product ID was found…») que llega como
 * error de GraphQL (ver `isUnknownProductError`); cualquier otro error se propaga.
 */
export function getProductBySlug(
  slug: string,
  locale: string = routing.defaultLocale,
): Promise<ProductDetail | null> {
  return readProductBySlug(slug, locale);
}

/**
 * Memoizado por petición (`cache` de React): la ficha lo pide en
 * `generateMetadata`, en la página y en sus secciones, y sin esto cada llamada era
 * una consulta a WordPress: GraphQL va por POST y la memoización de `fetch` de Next
 * solo cubre GET (en un render dinámico o con la caché de datos fría, cada llamada
 * llega a WordPress). Va aparte del export para que la clave sea siempre
 * `(slug, locale)` aunque el llamador omita el idioma.
 */
const readProductBySlug = cache(async function readProductBySlug(
  slug: string,
  locale: string,
): Promise<ProductDetail | null> {
  let data: { product: Localizable<RawProductNode> | null };
  try {
    const document = (await membershipsCatalogEnabled())
      ? PRODUCT_BY_SLUG_QUERY_WITH_MEMBERSHIPS
      : PRODUCT_BY_SLUG_QUERY;
    data = await fetchLocalizedGraphQL<{
      product: Localizable<RawProductNode> | null;
    }>(document, secondaryLocales(), {
      variables: { slug, locale },
      revalidate: CATALOG_REVALIDATE,
      tags: ["products"],
    });
  } catch (error) {
    if (isUnknownProductError(error)) return null;
    throw error;
  }

  const node = data.product;
  if (!node) return null;

  return {
    ...normalize(node, locale),
    description: pickTranslated(node, "description", locale),
    seoTitle: pickTranslated(node, "seoTitle", locale)?.trim() || null,
    seoDescription: pickTranslated(node, "seoDescription", locale)?.trim() || null,
    ...readIndexControls(node),
    sku: node.sku?.trim() || null,
    gtin: node.hweGtin?.trim() || null,
    gallery: (node.galleryImages?.nodes ?? [])
      .map((image) => image.sourceUrl?.trim() ?? "")
      .filter(Boolean),
    fields: readProductFields(node.hweFields),
    urlSlugs: urlSlugsByLocale(node),
    locales: translatedLocales(node, "name"),
    attributes:
      node.attributes?.nodes.map((a) => ({
        id: a.id,
        name: a.name,
        label: a.label ?? a.name,
        variation: a.variation ?? false,
        options: a.options,
      })) ?? [],
    variations:
      node.variations?.nodes.map((v) => ({
        databaseId: v.databaseId,
        price: v.price ?? null,
        regularPrice: v.regularPrice ?? null,
        salePrice: v.salePrice ?? null,
        stockStatus: v.stockStatus ?? null,
        attributes: v.attributes.nodes.map((a) => ({ name: a.name, value: a.value })),
      })) ?? [],
    reviews: {
      averageRating: node.reviews?.averageRating ?? 0,
      items: (node.reviews?.edges ?? []).map((e) => ({
        id: e.node.id,
        content: e.node.content ?? "",
        date: e.node.date ?? "",
        rating: e.rating,
        authorName: e.node.author?.node?.name ?? "Anónimo",
      })),
    },
    related: node.related?.nodes.map((related) => normalize(related, locale)) ?? [],
  };
});

/** Una ficha publicada tal como la necesitan el sitemap y el prerender. */
export interface ProductUrlEntry {
  /** Slug nativo (identidad de la ficha). */
  slug: string;
  /** Tramo de URL por idioma del sitio. */
  slugs: Record<string, string>;
  /** Nombre por idioma del sitio (con caída al nativo). */
  names: Record<string, string>;
  /** Idiomas del sitio en los que la ficha existe de verdad (el por defecto, siempre). */
  locales: string[];
  /**
   * Visibilidad de catálogo «oculta» (WooCommerce `HIDDEN`). La ficha sigue
   * siendo accesible por URL y se prerenderiza; el sitemap no la anuncia.
   */
  hidden: boolean;
  /** Caja SEO: con `noindex` o canónica ajena la ficha no se anuncia. */
  seoNoindex?: boolean | null;
  seoCanonical?: string | null;
  /** Última edición en WooCommerce (sin zona: hora del sitio). Vacío si no la trae. */
  modified?: string;
  /** Categoría principal, solo con una plantilla de ficha que lleve `{category}`. */
  category?: CatalogProduct["category"];
}

export interface GetProductUrlsOptions {
  /**
   * Recorre TODO el catálogo por cursor (hasta `MAX_URL_PAGES` tandas). Lo pide el
   * sitemap. Sin la opción se conserva la tanda única de 100 que consumen
   * `generateStaticParams` (ficha y landing): el presupuesto de prerender no cambia.
   */
  all?: boolean;
  /**
   * Relanza el fallo tras registrarlo. Lo pide el índice del catálogo: una lista vacía
   * por una caída la cachearía ISR como si fuera la buena (el sitemap prefiere seguir).
   */
  strict?: boolean;
}

const URL_PAGE_SIZE = 100;
/** Mismo tope que `getPostsIndex`: una lista sin fin no puede colgar el sitemap. */
const MAX_URL_PAGES = 20;

/** Forma cruda de la consulta de slugs (todo opcional: el stub de CI responde `{}`). */
interface RawProductUrlNode extends RawProductCategories {
  slug: string;
  name: string;
  modified?: string | null;
  seoNoindex?: boolean | null;
  seoCanonical?: string | null;
  catalogVisibility?: string | null;
}

interface ProductUrlsResponse {
  products?: {
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
    nodes?: Localizable<RawProductUrlNode>[];
  };
}

/**
 * Fichas publicadas con el slug de cada idioma y en cuáles existen, sin importar
 * el idioma de la página. Un fallo del catálogo da lista vacía y queda en el log:
 * el sitemap sigue con el resto.
 */
export async function getProductUrls(
  options: GetProductUrlsOptions = {},
): Promise<ProductUrlEntry[]> {
  try {
    const entries: ProductUrlEntry[] = [];
    const pages = options.all ? MAX_URL_PAGES : 1;
    let cursor: string | null = null;
    let pendingPages = false;
    for (let page = 0; page < pages; page++) {
      const data: ProductUrlsResponse =
        await fetchLocalizedGraphQL<ProductUrlsResponse>(
          PRODUCT_SLUGS_QUERY,
          secondaryLocales(),
          {
            variables: options.all
              ? { first: URL_PAGE_SIZE, after: cursor }
              : { first: URL_PAGE_SIZE },
            revalidate: CATALOG_REVALIDATE,
            tags: ["products"],
          },
        );
      for (const node of data.products?.nodes ?? []) {
        entries.push({
          slug: node.slug,
          slugs: urlSlugsByLocale(node),
          names: Object.fromEntries(
            routing.locales.map((l) => [
              l,
              pickTranslated(node, "name", l) ?? node.name,
            ]),
          ),
          locales: translatedLocales(node, "name"),
          hidden: node.catalogVisibility === "HIDDEN",
          ...(node.modified ? { modified: node.modified } : {}),
          ...readIndexControls(node),
          ...withPrimaryCategory(node),
        });
      }
      const { hasNextPage, endCursor } = data.products?.pageInfo ?? {};
      pendingPages = Boolean(hasNextPage && endCursor);
      if (!options.all || !pendingPages) break;
      cursor = endCursor ?? null;
    }
    if (options.all && pendingPages) {
      // El tope de 2000 fichas no debe ser silencioso: lo que quede fuera no se
      // anuncia en el sitemap, y el dueño tiene que saberlo por el log.
      logger.warn(
        {
          event: "catalog.product_urls_truncated",
          maxPages: MAX_URL_PAGES,
          pageSize: URL_PAGE_SIZE,
        },
        "El catálogo supera el tope de fichas del sitemap: quedan fichas sin anunciar",
      );
    }
    return entries;
  } catch (error) {
    logger.error(
      {
        event: "catalog.product_urls_failed",
        err: error instanceof Error ? error.message : error,
      },
      "No se pudo listar las fichas del catálogo",
    );
    if (options.strict) throw error;
    return [];
  }
}

/** Productos que `getCategory` trae por defecto con la categoría. */
const CATEGORY_PRODUCTS_DEFAULT = 24;

/**
 * Una categoría por su slug NATIVO, en `locale`. Como la ficha, pide las
 * traducciones de todos los idiomas: declara el hreflang de cada uno.
 *
 * `options.products` dice cuántos productos traer con ella (24 por defecto). Una
 * vista que los lee por su cuenta (paginados, filtrados) pasa `0` y la consulta
 * no los pide: resolver tarjetas que nadie pinta es la parte cara para WordPress.
 * Con `0`, `products` vuelve vacío.
 */
export async function getCategory(
  slug: string,
  locale: string = routing.defaultLocale,
  options: { products?: number } = {},
): Promise<{ category: ProductCategory; products: CatalogProduct[] } | null> {
  const requested = options.products ?? CATEGORY_PRODUCTS_DEFAULT;
  const first = Number.isInteger(requested) && requested > 0 ? requested : 0;
  const document = (await membershipsCatalogEnabled())
    ? CATEGORY_BY_SLUG_QUERY_WITH_MEMBERSHIPS
    : CATEGORY_BY_SLUG_QUERY;
  const data = await fetchLocalizedGraphQL<{
    productCategory:
      | (Localizable<ProductCategory> & {
          hweMembership?: unknown;
          products?: { nodes: Localizable<RawProductNode>[] };
        })
      | null;
  }>(document, secondaryLocales(), {
    variables: first > 0 ? { slug, first } : { slug, first: 1, withProducts: false },
    revalidate: CATALOG_REVALIDATE,
    tags: ["products"],
  });

  const cat = data.productCategory;
  if (!cat) return null;

  return {
    category: {
      id: cat.id,
      databaseId: cat.databaseId,
      name: pickTranslated(cat, "name", locale) ?? cat.name,
      slug: cat.slug,
      description: pickTranslated(cat, "description", locale),
      seoTitle: pickTranslated(cat, "seoTitle", locale)?.trim() || null,
      seoDescription: pickTranslated(cat, "seoDescription", locale)?.trim() || null,
      ...readIndexControls(cat),
      urlSlug: localizedUrlSlug(cat, locale),
      urlSlugs: urlSlugsByLocale(cat),
      locales: translatedLocales(cat, "name"),
      membership: normalizeMembershipRequirement(cat.hweMembership),
    },
    products: (cat.products?.nodes ?? []).map((node) => normalize(node, locale)),
  };
}

/**
 * Categorías con el nombre y el tramo de URL de `locale`. Con `allLocales` pide
 * las traducciones de todos los idiomas y añade `urlSlugs` y `locales` (sitemap
 * y llms.txt, que listan cada idioma sin importar el de la página).
 */
export async function getCategories(
  locale: string = routing.defaultLocale,
  options: { allLocales?: boolean } = {},
): Promise<ProductCategory[]> {
  try {
    const document = (await membershipsCatalogEnabled())
      ? CATEGORIES_QUERY_WITH_MEMBERSHIPS
      : CATEGORIES_QUERY;
    const data = await fetchLocalizedGraphQL<{
      productCategories: {
        nodes: Localizable<
          ProductCategory & { count: number; hweMembership?: unknown }
        >[];
      };
    }>(document, options.allLocales ? secondaryLocales() : locale, {
      variables: { first: 50 },
      revalidate: CATALOG_REVALIDATE,
      tags: ["products"],
    });
    return data.productCategories.nodes.map((c) => ({
      id: c.id,
      databaseId: c.databaseId,
      name: pickTranslated(c, "name", locale) ?? c.name,
      slug: c.slug,
      description: pickTranslated(c, "description", locale),
      urlSlug: localizedUrlSlug(c, locale),
      ...readIndexControls(c),
      membership: normalizeMembershipRequirement(c.hweMembership),
      ...(options.allLocales
        ? { urlSlugs: urlSlugsByLocale(c), locales: translatedLocales(c, "name") }
        : {}),
    }));
  } catch (error) {
    logReadFailure("catalog.categories_failed", error, {
      message: "No se pudo listar las categorías del catálogo",
    });
    return [];
  }
}

/**
 * Parámetros `{ locale, slug }` de `categories/[slug]` para `generateStaticParams`:
 * cada categoría, solo en los idiomas en que existe y con su tramo de URL. Sin
 * `generateStaticParams` la ruta se renderiza en cada petición (sin ISR, y un 404
 * o un 308 salen con status 200 por el streaming), así que aunque el catálogo no
 * responda (lista vacía) la ruta debe declararlo.
 */
export async function getCategoryStaticParams(): Promise<
  { locale: string; slug: string }[]
> {
  const categories = await getCategories(routing.defaultLocale, { allLocales: true });
  return categories.flatMap((category) =>
    (category.locales ?? []).flatMap((locale) => {
      const slug = category.urlSlugs?.[locale];
      return slug ? [{ locale, slug }] : [];
    }),
  );
}
