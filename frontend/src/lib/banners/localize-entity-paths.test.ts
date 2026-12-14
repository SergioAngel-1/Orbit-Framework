import { beforeEach, describe, expect, it, vi } from "vitest";
import { getCategories, getProductsBySlugs } from "@/lib/catalog/products";
import type { BannerPlacement, BannerSlide } from "./types";

// Una instancia con plantillas de ruta: los enlaces del catálogo salen con la ruta de la
// plantilla en todos los idiomas, y la forma de la plantilla también se reconoce.
vi.mock("@/instance/registry", () => ({
  instanceRegistry: {
    revalidationTags: [],
    entityPaths: { product: "/shop/{category}/{slug}", category: "/shop/{slug}" },
  },
}));
vi.mock("@/lib/catalog/products", () => ({
  getCategories: vi.fn(),
  getProductsBySlugs: vi.fn(),
}));
vi.mock("@/lib/observability/read-failure", () => ({ logReadFailure: vi.fn() }));

import { localizePlacement, parseCatalogHref } from "./localize";

const slide = (over: Partial<BannerSlide> = {}): BannerSlide => ({
  id: 1,
  image: "a.jpg",
  title: "T",
  ...over,
});
const placement = (slides: BannerSlide[]): BannerPlacement => ({
  slides,
  intervalMs: 6000,
});

beforeEach(() => {
  vi.mocked(getCategories).mockReset();
  vi.mocked(getProductsBySlugs).mockReset();
});

describe("banners con plantillas de ruta", () => {
  it("reconoce la forma de la plantilla", () => {
    expect(parseCatalogHref("/shop/velas/vela-roja?x=1")).toEqual({
      kind: "products",
      slug: "vela-roja",
      rest: "?x=1",
    });
    expect(parseCatalogHref("/shop/velas")).toEqual({
      kind: "categories",
      slug: "velas",
      rest: "",
    });
  });

  it("en el idioma por defecto emite la plantilla (y consulta el producto por su categoría)", async () => {
    vi.mocked(getProductsBySlugs).mockResolvedValue([
      {
        slug: "vela-roja",
        urlSlug: "vela-roja",
        category: { slug: "velas", urlSlug: "velas" },
      },
    ] as never);
    const out = await localizePlacement(
      placement([
        slide({
          ctaHref: "/products/vela-roja#opiniones",
          cta2Href: "/categories/velas",
          link: "/products/vela-roja/learn",
        }),
      ]),
      "es",
    );
    expect(getCategories).not.toHaveBeenCalled();
    expect(out.slides[0]).toMatchObject({
      ctaHref: "/shop/velas/vela-roja#opiniones",
      cta2Href: "/shop/velas",
      // La subruta de la ficha se queda en la ruta interna.
      link: "/products/vela-roja/learn",
    });
  });

  it("en un idioma secundario usa los tramos traducidos", async () => {
    vi.mocked(getProductsBySlugs).mockResolvedValue([
      {
        slug: "vela-roja",
        urlSlug: "red-candle",
        category: { slug: "velas", urlSlug: "candles" },
      },
    ] as never);
    vi.mocked(getCategories).mockResolvedValue([
      { slug: "velas", urlSlug: "candles" },
    ] as never);
    const out = await localizePlacement(
      placement([
        slide({ ctaHref: "/shop/velas/vela-roja", link: "/categories/velas" }),
      ]),
      "en",
    );
    expect(out.slides[0]).toMatchObject({
      ctaHref: "/shop/candles/red-candle",
      link: "/shop/candles",
    });
  });
});
