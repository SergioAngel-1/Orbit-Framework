import { describe, expect, it, vi } from "vitest";
import { categoryHref, productHref } from "./product-href";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

describe("productHref", () => {
  it("usa el slug de URL del idioma de la página cuando la lectura lo resolvió", () => {
    expect(productHref({ slug: "camiseta", urlSlug: "t-shirt" })).toBe(
      "/products/t-shirt",
    );
  });

  it("sin slug de URL usa el nativo (la ficha redirige al del idioma)", () => {
    expect(productHref({ slug: "camiseta" })).toBe("/products/camiseta");
    expect(productHref({ slug: "camiseta", urlSlug: null })).toBe("/products/camiseta");
    expect(productHref({ slug: "camiseta", urlSlug: "" })).toBe("/products/camiseta");
  });

  it("codifica el tramo: un slug con caracteres raros no rompe la ruta", () => {
    expect(productHref({ slug: "a b/c" })).toBe("/products/a%20b%2Fc");
  });
});

describe("categoryHref", () => {
  it("igual que el producto: el slug de URL si existe, si no el nativo", () => {
    expect(categoryHref({ slug: "amor-propio", urlSlug: "self-love" })).toBe(
      "/categories/self-love",
    );
    expect(categoryHref({ slug: "amor-propio" })).toBe("/categories/amor-propio");
  });
});

describe("con plantillas de ruta de la instancia (`entityPaths`)", () => {
  it("la ficha y la categoría salen con la ruta de la plantilla; las landings la reservan", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    vi.doMock("@/instance/registry", () => ({
      instanceRegistry: {
        revalidationTags: [],
        entityPaths: { product: "/shop/{category}/{slug}", category: "/shop/{slug}" },
      },
    }));
    try {
      const hrefs = await import("./product-href");
      expect(
        hrefs.productHref({
          slug: "camiseta",
          urlSlug: "t-shirt",
          category: { slug: "ropa", urlSlug: "clothes" },
        }),
      ).toBe("/shop/clothes/t-shirt");
      // Sin categoría (caso degradado): la ruta del núcleo.
      expect(hrefs.productHref({ slug: "camiseta" })).toBe("/products/camiseta");
      expect(hrefs.categoryHref({ slug: "ropa" })).toBe("/shop/ropa");
      const { reservedRootSegments } = await import("@/lib/landings/reserved-segments");
      expect(reservedRootSegments([]).has("shop")).toBe(true);
    } finally {
      vi.doUnmock("@/instance/registry");
      vi.resetModules();
    }
  });
});
