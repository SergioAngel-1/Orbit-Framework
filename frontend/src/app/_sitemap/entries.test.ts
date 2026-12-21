import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DEFAULTS } from "@/lib/config/defaults";
import type { SiteConfig } from "@/lib/config/types";

// El núcleo no depende del registro de la instancia: estos tests fijan el caso sin mapa
// público (los mapas se prueban en los `*.public-paths.test.ts`). El registro es mutable
// para probar `sitemap.pages` / `sitemap.exclude` sin tocar el del framework.
const registry = vi.hoisted(() => ({
  publicPaths: undefined as unknown,
  sitemap: undefined as unknown,
}));
vi.mock("@/instance/registry", () => ({ instanceRegistry: registry }));
// Registro de servidor (proveedores dinámicos del sitemap), también mutable.
const serverRegistry = vi.hoisted(() => ({ sitemap: undefined as unknown }));
vi.mock("@/instance/registry.server", () => ({
  instanceServerRegistry: serverRegistry,
}));
// Caché de datos de Next (proveedores dinámicos del sitemap): aquí llama directamente.
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => unknown) => load,
}));

let currentConfig: SiteConfig;
let degraded = false;
/** Landings de producto publicadas y los idiomas de cada una (módulo `product-landing`). */
const learn = vi.hoisted(() => ({
  slugs: [] as string[],
  locales: {} as Record<string, string[]>,
}));

vi.mock("@/lib/config", () => ({
  getSiteConfig: async () => currentConfig,
  isFallbackSiteConfig: () => degraded,
}));
vi.mock("@/lib/landings/product-bound-landings", () => ({
  getProductBoundLandingSlugs: async () => new Set(learn.slugs),
  getProductBoundLandingLocales: async () => learn.locales,
}));
vi.mock("@/lib/catalog/products", () => ({
  getProductUrls: async () => [
    {
      slug: "camiseta",
      slugs: { es: "camiseta", en: "t-shirt" },
      locales: ["es", "en"],
      hidden: false,
    },
    // Sin traducción: solo existe en el idioma por defecto.
    {
      slug: "gorra",
      slugs: { es: "gorra", en: "gorra" },
      locales: ["es"],
      hidden: false,
    },
    // Visibilidad «oculta»: accesible por URL, pero no se anuncia.
    {
      slug: "oculta",
      slugs: { es: "oculta", en: "hidden" },
      locales: ["es", "en"],
      hidden: true,
    },
    // Caja SEO: noindex, o canónica en otra URL. Accesibles, pero no se anuncian.
    {
      slug: "sin-indexar",
      slugs: { es: "sin-indexar", en: "sin-indexar" },
      locales: ["es"],
      hidden: false,
      seoNoindex: true,
    },
    {
      slug: "copia",
      slugs: { es: "copia", en: "copia" },
      locales: ["es"],
      hidden: false,
      seoCanonical: "https://mitienda.example/products/camiseta",
    },
    // Con fecha real de edición en WooCommerce.
    {
      slug: "fechada",
      slugs: { es: "fechada", en: "fechada" },
      locales: ["es"],
      hidden: false,
      modified: "2026-10-01T10:00:00",
    },
  ],
  getCategories: async () => [
    {
      slug: "ropa",
      urlSlugs: { es: "ropa", en: "clothes" },
      locales: ["es", "en"],
    },
    { slug: "privada", urlSlugs: { es: "privada" }, locales: ["es"], seoNoindex: true },
  ],
}));
vi.mock("@/lib/blog/posts", () => ({
  getPostSlugs: async () => [
    {
      slug: "con-fecha",
      modified: "2026-09-20T10:00:00",
      slugs: { es: "con-fecha", en: "with-date" },
      locales: ["es", "en"],
    },
    {
      slug: "sin-fecha",
      modified: null,
      slugs: { es: "sin-fecha", en: "sin-fecha" },
      locales: ["es"],
    },
    {
      slug: "sin-indexar",
      modified: null,
      slugs: { es: "sin-indexar" },
      locales: ["es"],
      seoNoindex: true,
    },
  ],
}));
vi.mock("@/lib/blog/categories", () => ({
  getBlogCategories: async () => [
    { name: "Guías", slug: "guias", description: null, count: 4 },
    { name: "Vacía", slug: "vacia", description: null, count: 0 },
    { name: "Sin categoría", slug: "uncategorized", description: null, count: 9 },
  ],
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { SITEMAP_SEGMENTS } from "@/lib/seo/sitemap-segments";
import { buildSitemapEntries, sitemapClosed } from "./entries";

beforeEach(() => {
  degraded = false;
  learn.slugs = [];
  learn.locales = {};
  registry.publicPaths = undefined;
  registry.sitemap = undefined;
  serverRegistry.sitemap = undefined;
  currentConfig = structuredClone(CONFIG_DEFAULTS);
  currentConfig.brand.url = "https://mitienda.example/";
});

describe("buildSitemapEntries", () => {
  it("el segmento de páginas lleva cada idioma y sus alternates con x-default", async () => {
    const entries = await buildSitemapEntries("paginas");
    const products = entries.filter((e) => e.url.endsWith("/products"));
    expect(products.map((e) => e.url)).toEqual([
      "https://mitienda.example/products",
      "https://mitienda.example/en/products",
    ]);
    expect(products[0]!.alternates!.languages).toEqual({
      es: "https://mitienda.example/products",
      en: "https://mitienda.example/en/products",
      "x-default": "https://mitienda.example/products",
    });
    // La home de un idioma con prefijo es /en, no /en/.
    expect(entries.map((e) => e.url)).toContain("https://mitienda.example/en");
  });

  it("la home sale sin barra final, igual que la canónica que emite Next", async () => {
    const entries = await buildSitemapEntries("paginas");
    const home = entries.find((e) => e.url === "https://mitienda.example");
    expect(home).toBeDefined();
    expect(home!.alternates!.languages).toEqual({
      es: "https://mitienda.example",
      en: "https://mitienda.example/en",
      "x-default": "https://mitienda.example",
    });
    expect(entries.map((e) => e.url)).not.toContain("https://mitienda.example/");
  });

  it("el catálogo lista fichas y categorías, con lastmod solo si es real", async () => {
    const entries = await buildSitemapEntries("catalogo");
    const urls = entries.map((e) => e.url);
    expect(urls).toContain("https://mitienda.example/products/camiseta");
    expect(urls).toContain("https://mitienda.example/en/categories/clothes");
    expect(urls).toContain("https://mitienda.example/products/archive");
    for (const entry of entries) {
      if (entry.url.endsWith("/products/fechada")) {
        expect(entry.lastModified).toEqual(new Date("2026-10-01T10:00:00"));
      } else {
        expect(entry).not.toHaveProperty("lastModified");
      }
    }
  });

  it("la caja SEO saca del sitemap lo marcado noindex o con canónica ajena", async () => {
    const catalog = (await buildSitemapEntries("catalogo")).map((e) => e.url);
    expect(catalog.some((url) => url.includes("/products/sin-indexar"))).toBe(false);
    expect(catalog.some((url) => url.includes("/products/copia"))).toBe(false);
    expect(catalog.some((url) => url.includes("/categories/privada"))).toBe(false);

    const blog = (await buildSitemapEntries("blog")).map((e) => e.url);
    expect(blog.some((url) => url.includes("/blog/sin-indexar"))).toBe(false);
    expect(blog).toContain("https://mitienda.example/blog/sin-fecha");
  });

  it("la ficha traducida usa el slug de cada idioma en la URL y en el hreflang", async () => {
    const entries = await buildSitemapEntries("catalogo");
    const es = entries.find(
      (e) => e.url === "https://mitienda.example/products/camiseta",
    )!;

    expect(es.alternates!.languages).toEqual({
      es: "https://mitienda.example/products/camiseta",
      en: "https://mitienda.example/en/products/t-shirt",
      "x-default": "https://mitienda.example/products/camiseta",
    });
    expect(entries.map((e) => e.url)).toContain(
      "https://mitienda.example/en/products/t-shirt",
    );
    // El slug nativo no sale bajo /en: ahí la URL es la traducida.
    expect(entries.map((e) => e.url)).not.toContain(
      "https://mitienda.example/en/products/camiseta",
    );
  });

  it("una ficha oculta no se anuncia, ni ella ni su landing, en ningún idioma", async () => {
    learn.slugs = ["oculta"];
    learn.locales = { oculta: ["es", "en"] };

    const urls = (await buildSitemapEntries("catalogo")).map((e) => e.url);

    expect(urls.some((url) => url.includes("/products/oculta"))).toBe(false);
    expect(urls.some((url) => url.includes("/products/hidden"))).toBe(false);
    expect(urls.some((url) => url.includes("oculta/learn"))).toBe(false);
    // La visible sigue saliendo, con todas sus filas por idioma.
    expect(urls).toContain("https://mitienda.example/products/camiseta");
    expect(urls).toContain("https://mitienda.example/en/products/t-shirt");
  });

  it("sin traducción no se anuncia el idioma: ni fila ni hreflang", async () => {
    const urls = (await buildSitemapEntries("catalogo")).map((e) => e.url);
    expect(urls).toContain("https://mitienda.example/products/gorra");
    expect(urls).not.toContain("https://mitienda.example/en/products/gorra");

    const blog = (await buildSitemapEntries("blog")).map((e) => e.url);
    expect(blog).toContain("https://mitienda.example/en/blog/with-date");
    expect(blog).not.toContain("https://mitienda.example/en/blog/sin-fecha");
  });

  describe("landings de producto (módulo product-landing)", () => {
    const catalog = async () =>
      (await buildSitemapEntries("catalogo")).map((entry) => entry.url);

    it("sin landings publicadas no hay filas /learn", async () => {
      expect((await catalog()).some((url) => url.includes("/learn"))).toBe(false);
    });

    it("una landing publicada y traducida se anuncia en cada idioma con su slug", async () => {
      learn.slugs = ["camiseta"];
      learn.locales = { camiseta: ["es", "en"] };

      const entries = await buildSitemapEntries("catalogo");
      const urls = entries.map((entry) => entry.url);
      const es = entries.find(
        (entry) => entry.url === "https://mitienda.example/products/camiseta/learn",
      )!;

      expect(urls).toContain("https://mitienda.example/en/products/t-shirt/learn");
      expect(es.alternates!.languages).toEqual({
        es: "https://mitienda.example/products/camiseta/learn",
        en: "https://mitienda.example/en/products/t-shirt/learn",
        "x-default": "https://mitienda.example/products/camiseta/learn",
      });
    });

    it("sin traducción de la landing no se anuncia el idioma", async () => {
      learn.slugs = ["camiseta"];
      learn.locales = { camiseta: ["es"] };

      const urls = await catalog();

      expect(urls).toContain("https://mitienda.example/products/camiseta/learn");
      expect(urls.some((url) => url.includes("/en/products/t-shirt/learn"))).toBe(
        false,
      );
    });

    it("sin idiomas verificados (lectura fallida) solo se anuncia el idioma por defecto", async () => {
      learn.slugs = ["camiseta"];
      learn.locales = {};

      const urls = await catalog();

      expect(urls).toContain("https://mitienda.example/products/camiseta/learn");
      expect(
        urls.some(
          (url) =>
            url.startsWith("https://mitienda.example/en/") && url.endsWith("/learn"),
        ),
      ).toBe(false);
    });

    it("el idioma debe existir también en la ficha", async () => {
      learn.slugs = ["gorra"];
      learn.locales = { gorra: ["es", "en"] };

      const urls = await catalog();

      expect(urls).toContain("https://mitienda.example/products/gorra/learn");
      expect(urls.some((url) => url.includes("/en/products/gorra/learn"))).toBe(false);
    });
  });

  describe("landings editoriales (módulo landings)", () => {
    const pages = async () =>
      (await buildSitemapEntries("paginas")).map((entry) => entry.url);

    beforeEach(() => {
      currentConfig.modules = { ...currentConfig.modules, landings: true };
      currentConfig.landings = {
        registry: "guia | Guía | article\nborrador | Borrador | article",
        editorial: {
          guia: {
            published: true,
            url: { base: "area", path: "guia-de-uso", path_en: "usage-guide" },
            seo: { title_en: "Usage guide", date_modified: "2026-03-01" },
          },
          borrador: { published: false },
        },
      };
    });

    it("sin el módulo no hay filas ni índice", async () => {
      currentConfig.modules = { ...currentConfig.modules, landings: false };

      expect((await pages()).some((url) => url.includes("/learn"))).toBe(false);
    });

    it("lista la landing publicada con el tramo de cada idioma y su alternates", async () => {
      const entries = await buildSitemapEntries("paginas");
      const es = entries.find(
        (e) => e.url === "https://mitienda.example/learn/guia-de-uso",
      )!;

      expect(entries.map((e) => e.url)).toContain(
        "https://mitienda.example/en/learn/usage-guide",
      );
      expect(entries.map((e) => e.url)).toContain("https://mitienda.example/learn");
      expect(es.alternates!.languages).toEqual({
        es: "https://mitienda.example/learn/guia-de-uso",
        en: "https://mitienda.example/en/learn/usage-guide",
        "x-default": "https://mitienda.example/learn/guia-de-uso",
      });
      // La fecha de revisión del editor es la única que se declara.
      expect(es.lastModified).toBeInstanceOf(Date);
    });

    it("sin traducción no anuncia el idioma y no lista las sin publicar", async () => {
      currentConfig.landings.editorial.guia = {
        published: true,
        url: { base: "area", path: "guia-de-uso" },
      };

      const urls = await pages();

      expect(urls).toContain("https://mitienda.example/learn/guia-de-uso");
      expect(urls.some((url) => url.includes("/en/learn/"))).toBe(false);
      expect(urls.some((url) => url.includes("borrador"))).toBe(false);
    });
  });

  it("el blog solo emite lastmod cuando hay fecha real", async () => {
    const entries = await buildSitemapEntries("blog");
    const dated = entries.find((e) => e.url.endsWith("/blog/con-fecha"))!;
    const undated = entries.find((e) => e.url.endsWith("/blog/sin-fecha"))!;
    expect(dated.lastModified).toBeInstanceOf(Date);
    expect(undated).not.toHaveProperty("lastModified");
  });

  it("el blog lleva el archivo y solo las categorías que su página sirve", async () => {
    const urls = (await buildSitemapEntries("blog")).map((e) => e.url);
    expect(urls).toContain("https://mitienda.example/blog/archive");
    expect(urls).toContain("https://mitienda.example/blog/category/guias");
    expect(urls.some((u) => u.includes("/category/vacia"))).toBe(false);
    expect(urls.some((u) => u.includes("/category/uncategorized"))).toBe(false);
  });

  describe("sitemap de la instancia (InstanceRegistry.sitemap)", () => {
    const urls = async (segmento: "paginas" | "catalogo" = "paginas") =>
      (await buildSitemapEntries(segmento)).map((entry) => entry.url);

    it("una página declarada sale en el segmento `paginas` en todos los idiomas, con alternates", async () => {
      registry.sitemap = {
        pages: [{ path: "/guide", changeFrequency: "weekly", priority: 0.7 }],
      };

      const entries = await buildSitemapEntries("paginas");
      const es = entries.find((e) => e.url === "https://mitienda.example/guide")!;

      expect(es.changeFrequency).toBe("weekly");
      expect(es.priority).toBe(0.7);
      expect(es.alternates!.languages).toEqual({
        es: "https://mitienda.example/guide",
        en: "https://mitienda.example/en/guide",
        "x-default": "https://mitienda.example/guide",
      });
      expect(await urls()).toContain("https://mitienda.example/en/guide");
    });

    it("con publicPaths, la URL pública de la página es la de la instancia", async () => {
      registry.publicPaths = { "/guide": "/guia" };
      registry.sitemap = { pages: [{ path: "/guide" }] };

      const entries = await buildSitemapEntries("paginas");
      expect(entries.map((e) => e.url)).toContain("https://mitienda.example/guia");
      expect(entries.map((e) => e.url)).toContain("https://mitienda.example/en/guia");
      expect(entries.map((e) => e.url)).not.toContain("https://mitienda.example/guide");
    });

    it("una ruta que ya está en el núcleo no se duplica", async () => {
      registry.sitemap = {
        pages: [
          { path: "/about" },
          { path: "/contact", changeFrequency: "weekly", priority: 0.9 },
        ],
      };

      const about = (await buildSitemapEntries("paginas")).filter(
        (entry) => entry.url === "https://mitienda.example/about",
      );
      expect(about).toHaveLength(1);
      expect(about[0]!.priority).toBe(0.5);
      const contact = (await buildSitemapEntries("paginas")).filter(
        (entry) => entry.url === "https://mitienda.example/contact",
      );
      expect(contact).toHaveLength(1);
      expect(contact[0]!.priority).toBe(0.4);
    });

    it("una exclusión exacta retira el documento legal del sitemap", async () => {
      registry.sitemap = { exclude: ["/legal/privacy"] };

      const all = await urls();
      expect(all).toContain("https://mitienda.example/legal/cookies");
      expect(all).not.toContain("https://mitienda.example/legal/privacy");
      expect(all).not.toContain("https://mitienda.example/en/legal/privacy");
    });

    it("una exclusión con `/*` retira el prefijo (fichas y landings) sin tocar textos que solo empiezan igual", async () => {
      registry.sitemap = {
        pages: [{ path: "/products-extra" }],
        exclude: ["/products/*"],
      };

      const all = await urls("catalogo");
      expect(all).not.toContain("https://mitienda.example/products/camiseta");
      // Lo que no cuelga de `/products/` sigue anunciado.
      expect(all).toContain("https://mitienda.example/en/categories/clothes");
      expect((await urls()).filter((url) => url.includes("/products"))).toEqual([
        "https://mitienda.example/products-extra",
        "https://mitienda.example/en/products-extra",
      ]);

      learn.slugs = ["camiseta"];
      learn.locales = { camiseta: ["es", "en"] };
      expect((await urls("catalogo")).some((url) => url.includes("/learn"))).toBe(
        false,
      );
    });

    it("una exclusión exacta retira la ficha y la categoría concretas, en todos los idiomas", async () => {
      registry.sitemap = { exclude: ["/products/camiseta", "/categories/ropa"] };

      const all = await urls("catalogo");
      expect(all).not.toContain("https://mitienda.example/products/camiseta");
      expect(all).not.toContain("https://mitienda.example/en/products/t-shirt");
      expect(all).not.toContain("https://mitienda.example/categories/ropa");
      expect(all).not.toContain("https://mitienda.example/en/categories/clothes");
      expect(all).toContain("https://mitienda.example/products/gorra");
    });

    it("excluir y redeclarar la misma ruta hace que gane la declaración de la instancia", async () => {
      registry.sitemap = {
        pages: [{ path: "/about", changeFrequency: "weekly", priority: 0.9 }],
        exclude: ["/about"],
      };

      const about = (await buildSitemapEntries("paginas")).filter(
        (entry) => entry.url === "https://mitienda.example/about",
      );
      expect(about).toHaveLength(1);
      expect(about[0]!.priority).toBe(0.9);
    });

    it("sin el campo, la salida es idéntica a la de listas vacías", async () => {
      const baseline = JSON.stringify(await buildSitemapEntries("paginas"));
      registry.sitemap = { pages: [], exclude: [] };
      serverRegistry.sitemap = { dynamic: [] };
      expect(JSON.stringify(await buildSitemapEntries("paginas"))).toBe(baseline);
    });
  });

  describe("entradas dinámicas de la instancia (registro de servidor, contrato 2.10)", () => {
    const urls = async (segmento: "paginas" | "catalogo") =>
      (await buildSitemapEntries(segmento)).map((entry) => entry.url);

    it("las fichas del proveedor salen en su segmento, por idioma, con su ruta y su fecha", async () => {
      registry.sitemap = { exclude: ["/courses/*"] };
      serverRegistry.sitemap = {
        dynamic: [
          {
            id: "cursos",
            tags: ["products"],
            load: async () => [
              {
                path: "/courses/uno",
                paths: { en: "/courses/one" },
                changeFrequency: "weekly",
                priority: 0.7,
                lastModified: "2026-12-01T10:00:00Z",
              },
              { path: "/courses/solo-es", locales: ["es"] },
            ],
          },
        ],
      };

      const catalog = await buildSitemapEntries("catalogo");
      const uno = catalog.find(
        (e) => e.url === "https://mitienda.example/courses/uno",
      )!;
      expect(uno.lastModified).toEqual(new Date("2026-12-01T10:00:00Z"));
      expect(uno.alternates!.languages).toMatchObject({
        en: "https://mitienda.example/en/courses/one",
      });
      const list = catalog.map((e) => e.url);
      // Ganan a `exclude`, como las páginas propias.
      expect(list).toContain("https://mitienda.example/en/courses/one");
      expect(list).toContain("https://mitienda.example/courses/solo-es");
      expect(list).not.toContain("https://mitienda.example/en/courses/solo-es");
      // Las fichas del núcleo siguen ahí.
      expect(list).toContain("https://mitienda.example/products/camiseta");
      expect(await urls("paginas")).not.toContain(
        "https://mitienda.example/courses/uno",
      );
    });

    it("un proveedor caído no tumba el segmento: salen las fichas del núcleo", async () => {
      const baseline = await urls("catalogo");
      serverRegistry.sitemap = {
        dynamic: [
          {
            id: "roto",
            tags: ["products"],
            load: async () => Promise.reject(new Error("CMS caído")),
          },
        ],
      };

      expect(await urls("catalogo")).toEqual(baseline);
    });

    it("no duplica una ruta que el núcleo ya anuncia", async () => {
      serverRegistry.sitemap = {
        dynamic: [
          {
            id: "dup",
            segment: "paginas",
            tags: ["site-config"],
            load: async () => [{ path: "/about", priority: 0.9 }],
          },
        ],
      };

      const about = (await buildSitemapEntries("paginas")).filter(
        (entry) => entry.url === "https://mitienda.example/about",
      );
      expect(about).toHaveLength(1);
      expect(about[0]!.priority).toBe(0.5);
    });
  });

  it("con la config degradada emite un urlset vacío, no URLs con el dominio por defecto", async () => {
    degraded = true;
    for (const segment of SITEMAP_SEGMENTS) {
      expect(await buildSitemapEntries(segment)).toEqual([]);
    }
  });

  it("no anuncia vistas privadas ni derivadas", async () => {
    const all = (
      await Promise.all(SITEMAP_SEGMENTS.map((s) => buildSitemapEntries(s)))
    ).flat();
    for (const { url } of all) {
      expect(url).not.toMatch(/\/(account|cart|checkout|login|register)(\/|$)/);
      expect(url).not.toContain("?");
    }
  });
});

// Con el sitio en `noindex` (panel: SEO → Indexación, o la guarda `HWE_NOINDEX`) el
// sitemap no anuncia nada: un sitemap que lista URLs `noindex` es una señal
// contradictoria que Search Console marca como error en cada una.
describe("sitemap con el sitio en noindex", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("noindex en el panel: todos los segmentos salen vacíos", async () => {
    currentConfig.seo.robots = "noindex,nofollow";

    expect(await sitemapClosed()).toBe(true);
    for (const segmento of SITEMAP_SEGMENTS) {
      expect(await buildSitemapEntries(segmento)).toEqual([]);
    }
  });

  it("la guarda HWE_NOINDEX también lo vacía", async () => {
    vi.stubEnv("HWE_NOINDEX", "true");

    expect(await sitemapClosed()).toBe(true);
    expect(await buildSitemapEntries("paginas")).toEqual([]);
  });

  it("indexable: el sitemap sigue abierto", async () => {
    expect(await sitemapClosed()).toBe(false);
    expect((await buildSitemapEntries("paginas")).length).toBeGreaterThan(0);
  });
});
