import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DEFAULTS } from "@/lib/config/defaults";
import type { SiteConfig } from "@/lib/config/types";

// ============================================================================
//  Sitemap y llms.txt con plantillas de ruta de la instancia (`entityPaths`): la
//  ficha y la categoría salen con la ruta de la plantilla en cada idioma, y una
//  exclusión de la forma pública también las saca.
// ============================================================================

vi.mock("@/instance/registry", () => ({
  instanceRegistry: {
    revalidationTags: [],
    entityPaths: { product: "/shop/{category}/{slug}", category: "/shop/{slug}" },
    sitemap: { exclude: ["/shop/oculta/*"] },
  },
}));

let currentConfig: SiteConfig;

vi.mock("@/lib/config", () => ({
  getSiteConfig: async () => currentConfig,
  isFallbackSiteConfig: () => false,
}));
vi.mock("@/lib/landings/product-bound-landings", () => ({
  getProductBoundLandingSlugs: async () => new Set<string>(),
  getProductBoundLandingLocales: async () => ({}),
}));
vi.mock("@/lib/catalog/products", () => ({
  getProductUrls: async () => [
    {
      slug: "vela-roja",
      slugs: { es: "vela-roja", en: "red-candle" },
      names: { es: "Vela roja", en: "Red candle" },
      locales: ["es", "en"],
      hidden: false,
      category: { slug: "velas", urlSlugs: { es: "velas", en: "candles" } },
    },
    {
      slug: "secreta",
      slugs: { es: "secreta", en: "secreta" },
      names: { es: "Secreta", en: "Secreta" },
      locales: ["es"],
      hidden: false,
      category: { slug: "oculta", urlSlugs: { es: "oculta", en: "oculta" } },
    },
  ],
  getCategories: async () => [
    {
      id: "c1",
      databaseId: 5,
      name: "Velas",
      slug: "velas",
      description: null,
      urlSlug: "velas",
      urlSlugs: { es: "velas", en: "candles" },
    },
  ],
}));
vi.mock("@/lib/blog/posts", () => ({ getPostSlugs: async () => [] }));
vi.mock("@/lib/blog/categories", () => ({ getBlogCategories: async () => [] }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import { buildSitemapEntries } from "./entries";
import { buildLlmsTxt } from "@/app/_llms/build";

beforeEach(() => {
  currentConfig = structuredClone(CONFIG_DEFAULTS);
  currentConfig.brand.url = "https://mitienda.example/";
  currentConfig.geo.llms_txt_enabled = true;
});

describe("sitemap con plantillas de ruta", () => {
  it("la ficha sale con su categoría en cada idioma, con sus alternates", async () => {
    const urls = (await buildSitemapEntries("catalogo")).map((entry) => entry.url);
    expect(urls).toContain("https://mitienda.example/shop/velas/vela-roja");
    expect(urls).toContain("https://mitienda.example/en/shop/candles/red-candle");
    expect(urls).toContain("https://mitienda.example/shop/velas");
    expect(urls).toContain("https://mitienda.example/en/shop/candles");
    expect(urls.some((url) => url.includes("/products/vela-roja"))).toBe(false);
    expect(urls.some((url) => url.includes("/categories/"))).toBe(false);
    const entry = (await buildSitemapEntries("catalogo")).find((e) =>
      e.url.endsWith("/shop/velas/vela-roja"),
    );
    expect(entry!.alternates!.languages).toEqual({
      es: "https://mitienda.example/shop/velas/vela-roja",
      en: "https://mitienda.example/en/shop/candles/red-candle",
      "x-default": "https://mitienda.example/shop/velas/vela-roja",
    });
  });

  it("una exclusión de la forma pública de la plantilla también cuenta", async () => {
    const urls = (await buildSitemapEntries("catalogo")).map((entry) => entry.url);
    expect(urls.some((url) => url.includes("secreta"))).toBe(false);
  });
});

describe("llms.txt con plantillas de ruta", () => {
  it("las categorías enlazan a la ruta de la plantilla", async () => {
    const body = (await buildLlmsTxt("es"))!;
    expect(body).toContain("(https://mitienda.example/shop/velas)");
    expect(body).not.toContain("/categories/");
  });
});
