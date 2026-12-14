import { describe, expect, it, vi } from "vitest";

vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

import {
  entityPath,
  entityPathsByLocale,
  entityRootSegments,
  entityTemplate,
  matchEntityPath,
  pickPrimaryCategory,
  productTemplateNeedsCategory,
  validateEntityPaths,
} from "./entity-paths";

const TEMPLATES = { product: "/shop/{category}/{slug}", category: "/shop/{slug}" };

const product = {
  slug: "vela-roja",
  urlSlug: "red-candle",
  urlSlugs: { es: "vela-roja", en: "red-candle" },
  category: {
    slug: "velas",
    urlSlug: "candles",
    urlSlugs: { es: "velas", en: "candles" },
  },
};

describe("entityPath", () => {
  it("sin plantilla, la ruta del núcleo de siempre", () => {
    expect(entityPath("product", product, { templates: undefined })).toBe(
      "/products/red-candle",
    );
    expect(entityPath("category", { slug: "velas" }, { templates: undefined })).toBe(
      "/categories/velas",
    );
    // Con el registro (vacío) por defecto, igual.
    expect(entityPath("product", { slug: "a b" })).toBe("/products/a%20b");
  });

  it("con plantilla, rellena los marcadores con el tramo del idioma", () => {
    expect(entityPath("product", product, { templates: TEMPLATES })).toBe(
      "/shop/candles/red-candle",
    );
    expect(entityPath("product", product, { templates: TEMPLATES, locale: "es" })).toBe(
      "/shop/velas/vela-roja",
    );
    expect(
      entityPath("category", product.category, { templates: TEMPLATES, locale: "en" }),
    ).toBe("/shop/candles");
  });

  it("codifica los tramos", () => {
    expect(
      entityPath(
        "product",
        { slug: "año nuevo", category: { slug: "ñandú" } },
        { templates: TEMPLATES },
      ),
    ).toBe("/shop/%C3%B1and%C3%BA/a%C3%B1o%20nuevo");
  });

  it("producto sin categoría con `{category}`: cae a la ruta del núcleo", () => {
    expect(entityPath("product", { slug: "x" }, { templates: TEMPLATES })).toBe(
      "/products/x",
    );
  });

  it("una plantilla igual a la del núcleo equivale a no tenerla", () => {
    expect(entityTemplate("product", { product: "/products/{slug}" })).toBeUndefined();
  });

  it("por idioma", () => {
    expect(entityPathsByLocale("product", product, ["es", "en"], TEMPLATES)).toEqual({
      es: "/shop/velas/vela-roja",
      en: "/shop/candles/red-candle",
    });
    expect(entityPathsByLocale("product", product, ["es", "en"], undefined)).toEqual({
      es: "/products/vela-roja",
      en: "/products/red-candle",
    });
  });
});

describe("matchEntityPath", () => {
  it("reconoce la ruta de la plantilla, exacta y decodificada", () => {
    expect(
      matchEntityPath("product", ["shop", "velas", "vela%20roja"], TEMPLATES),
    ).toEqual({
      slug: "vela roja",
      category: "velas",
    });
    expect(matchEntityPath("category", ["shop", "velas"], TEMPLATES)).toEqual({
      slug: "velas",
    });
    expect(matchEntityPath("product", ["shop", "velas"], TEMPLATES)).toBeNull();
    expect(
      matchEntityPath("product", ["shop", "a", "b", "learn"], TEMPLATES),
    ).toBeNull();
    expect(matchEntityPath("product", ["tienda", "a", "b"], TEMPLATES)).toBeNull();
  });

  it("sin plantilla no reconoce nada", () => {
    expect(matchEntityPath("product", ["products", "x"], undefined)).toBeNull();
  });
});

describe("validateEntityPaths", () => {
  const options = {
    locales: ["es", "en"],
    internalRoots: ["products", "categories", "cart"],
    publicPaths: { "/about": "/nosotros" },
  };

  it("acepta plantillas válidas y la ausencia del campo", () => {
    expect(() => validateEntityPaths(TEMPLATES, options)).not.toThrow();
    expect(() => validateEntityPaths(undefined, options)).not.toThrow();
    expect(() =>
      validateEntityPaths({ product: "/products/{slug}" }, options),
    ).not.toThrow();
  });

  it.each([
    [{ product: "/shop/{familia}/{slug}" }, /marcador desconocido/],
    [{ category: "/shop/{category}/{slug}" }, /marcador desconocido/],
    [{ product: "/shop/{category}" }, /\{slug\}/],
    [{ product: "/api/{slug}" }, /api/],
    [{ product: "/en/{slug}" }, /idioma/],
    [{ product: "/cart/{slug}" }, /núcleo/],
    [{ product: "/products/{category}/{slug}" }, /núcleo/],
    [{ category: "/nosotros/{slug}" }, /publicPaths/],
    [{ product: "/{slug}" }, /primer tramo/],
    [{ product: "/shop/x{slug}" }, /tramo entero/],
    [{ product: "/shop/{slug}/" }, /acabar/],
    [{ product: "shop/{slug}" }, /empezar/],
    [{ product: "/shop/{slug}", category: "/shop/{slug}" }, /no se distinguen/],
    [{ producto: "/shop/{slug}" }, /clave desconocida/],
  ])("rechaza %j", (templates, message) => {
    expect(() =>
      validateEntityPaths(
        templates as Parameters<typeof validateEntityPaths>[0],
        options,
      ),
    ).toThrow(message);
  });
});

describe("pickPrimaryCategory", () => {
  it("elige la hoja, no el padre", () => {
    const result = pickPrimaryCategory([
      { databaseId: 3, slug: "padre", parentDatabaseId: null },
      { databaseId: 9, slug: "hija", parentDatabaseId: 3 },
    ]);
    expect(result).toEqual({
      category: { databaseId: 9, slug: "hija", parentDatabaseId: 3 },
      ambiguous: false,
    });
  });

  it("con varias hojas, la de menor id y marca la ambigüedad", () => {
    const result = pickPrimaryCategory([
      { databaseId: 12, slug: "b", parentDatabaseId: 0 },
      { databaseId: 7, slug: "a", parentDatabaseId: 0 },
    ]);
    expect(result?.category.slug).toBe("a");
    expect(result?.ambiguous).toBe(true);
  });

  it("sin categorías, null", () => {
    expect(pickPrimaryCategory([])).toBeNull();
  });
});

describe("auxiliares", () => {
  it("productTemplateNeedsCategory y entityRootSegments", () => {
    expect(productTemplateNeedsCategory(TEMPLATES)).toBe(true);
    expect(productTemplateNeedsCategory({ product: "/p/{slug}" })).toBe(false);
    expect(productTemplateNeedsCategory(undefined)).toBe(false);
    expect(entityRootSegments(TEMPLATES)).toEqual(["shop"]);
    expect(entityRootSegments(undefined)).toEqual([]);
  });
});
