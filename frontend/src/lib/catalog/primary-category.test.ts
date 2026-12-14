import { beforeEach, describe, expect, it, vi } from "vitest";

const warn = vi.fn();
vi.mock("@/lib/observability/logger", () => ({
  logger: {
    warn: (...args: unknown[]) => warn(...args),
    error: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

import {
  readPrimaryCategory,
  resetPrimaryCategoryWarningsForTests,
} from "./primary-category";

beforeEach(() => {
  warn.mockClear();
  resetPrimaryCategoryWarningsForTests();
});

describe("readPrimaryCategory", () => {
  it("sin el campo en la respuesta, undefined (el producto no lleva categoría)", () => {
    expect(readPrimaryCategory({ slug: "x" }, "es")).toBeUndefined();
  });

  it("la hoja, con su tramo por idioma (traducción aplanada)", () => {
    const category = readPrimaryCategory(
      {
        slug: "vela",
        productCategories: {
          nodes: [
            { databaseId: 2, slug: "hogar", parentDatabaseId: null },
            { databaseId: 5, slug: "velas", parentDatabaseId: 2, slug_en: "candles" },
          ],
        },
      },
      "en",
    );
    expect(category).toEqual({
      slug: "velas",
      urlSlug: "candles",
      urlSlugs: { es: "velas", en: "candles" },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("varias hojas: la de menor id y un aviso estructurado, una vez por producto", () => {
    const node = {
      slug: "vela",
      productCategories: {
        nodes: [
          { databaseId: 9, slug: "b", parentDatabaseId: 0 },
          { databaseId: 4, slug: "a", parentDatabaseId: 0 },
        ],
      },
    };
    expect(readPrimaryCategory(node)?.slug).toBe("a");
    readPrimaryCategory(node);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({
      event: "catalog.entity_path_category_ambiguous",
      product: "vela",
      chosen: "a",
    });
  });

  it("sin categorías, null", () => {
    expect(
      readPrimaryCategory({ slug: "x", productCategories: { nodes: [] } }),
    ).toBeNull();
  });
});

describe("consultas del catálogo", () => {
  it("sin plantilla con `{category}`, no piden las categorías (consultas de siempre)", async () => {
    const queries = await import("@/lib/woocommerce/queries");
    expect(queries.PRODUCTS_QUERY).not.toContain("productCategories");
    expect(queries.PRODUCT_BY_SLUG_QUERY).not.toContain("productCategories");
    expect(queries.PRODUCT_SLUGS_QUERY).not.toContain("productCategories");
  });

  it("con la plantilla, las piden con su padre y su slug traducible", async () => {
    vi.resetModules();
    vi.doMock("@/instance/registry", () => ({
      instanceRegistry: { entityPaths: { product: "/shop/{category}/{slug}" } },
    }));
    try {
      const queries = await import("@/lib/woocommerce/queries");
      for (const document of [
        queries.PRODUCTS_QUERY,
        queries.PRODUCT_BY_SLUG_QUERY_WITH_MEMBERSHIPS,
        queries.PRODUCT_SLUGS_QUERY,
      ]) {
        expect(document).toContain("productCategories(first: 20)");
        expect(document).toContain("parentDatabaseId");
        expect(document).toContain("# @translation ProductCategory: slug");
      }
    } finally {
      vi.doUnmock("@/instance/registry");
      vi.resetModules();
    }
  });
});
