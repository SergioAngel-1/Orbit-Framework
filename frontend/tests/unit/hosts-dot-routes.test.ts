import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DEFAULTS } from "@/lib/config/defaults";
import type { SiteConfig } from "@/lib/config/types";

// ============================================================================
//  Rutas con punto con tiendas por host (`HWE_HOSTS`). No pasan por el proxy, así
//  que cada una resuelve el host:
//    - host cerrado: robots.txt sin ninguna línea `Allow` (también con HWE_NOINDEX);
//      sitemap, segmentos, llms.txt, indexnow.txt y security.txt → 404;
//    - tienda sin activar: sitemap y llms.txt → 404; activados, con su host;
//    - host desconocido: 404;
//    - IndexNow solo anuncia productos con `hwe_announce: true`.
// ============================================================================

let currentConfig: SiteConfig;

vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));
vi.mock("@/lib/config", () => ({
  getSiteConfig: async () => currentConfig,
  isFallbackSiteConfig: () => false,
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/catalog/products", () => ({
  getProductUrls: async () => [{ slug: "vela", modified: null }],
  getCategories: async () => [],
}));
vi.mock("@/lib/landings/product-bound-landings", () => ({
  getProductBoundLandingSlugs: async () => new Set(),
  getProductBoundLandingLocales: async () => ({}),
}));
vi.mock("@/lib/blog/posts", () => ({ getPostSlugs: async () => [] }));
vi.mock("@/lib/blog/categories", () => ({ getBlogCategories: async () => [] }));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    este: { hosts: ["este.tienda.example"], class: "store", sitemap: true },
    sur: { hosts: ["sur.tienda.example"], class: "closed" },
  },
});

function get(url: string): Request {
  return new Request(url, { headers: { host: new URL(url).host } });
}

beforeEach(() => {
  const c = structuredClone(CONFIG_DEFAULTS);
  c.brand.url = "https://tienda.example";
  currentConfig = c;
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("HWE_HOSTS", MAP);
  vi.stubEnv("ALLOWED_ORIGIN", "https://tienda.example");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("robots.txt", () => {
  it("host cerrado: todo vetado, sin ninguna línea Allow ni Sitemap", async () => {
    const { GET } = await import("@/app/robots.txt/route");
    for (const noindex of ["", "true"]) {
      vi.stubEnv("HWE_NOINDEX", noindex);
      const res = await GET(get("https://sur.tienda.example/robots.txt"));
      const body = await res.text();
      expect(body).toBe("User-agent: *\nDisallow: /\n");
      expect(body).not.toMatch(/Allow/);
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });

  it("tienda sin sitemap: reglas del sitio sin línea Sitemap; con sitemap, su host", async () => {
    const { GET } = await import("@/app/robots.txt/route");
    const norte = await (
      await GET(get("https://norte.tienda.example/robots.txt"))
    ).text();
    expect(norte).not.toMatch(/Sitemap:/);
    const este = await (
      await GET(get("https://este.tienda.example/robots.txt"))
    ).text();
    expect(este).toMatch(/Sitemap: https:\/\/este\.tienda\.example\/sitemap\.xml/);
  });

  it("el principal sigue igual y un host desconocido da 404", async () => {
    const { GET } = await import("@/app/robots.txt/route");
    const main = await (await GET(get("https://tienda.example/robots.txt"))).text();
    expect(main).toMatch(/Sitemap: https:\/\/tienda\.example\/sitemap\.xml/);
    expect((await GET(get("https://otro.example/robots.txt"))).status).toBe(404);
  });
});

describe("sitemap", () => {
  it("host cerrado, tienda sin activar y desconocido → 404 (índice y segmentos)", async () => {
    const index = await import("@/app/sitemap.xml/route");
    const segment = await import("@/app/sitemap/[segmento]/route");
    const params = { params: Promise.resolve({ segmento: "catalogo.xml" }) };
    for (const host of ["sur", "norte"]) {
      const url = `https://${host}.tienda.example`;
      expect((await index.GET(get(`${url}/sitemap.xml`))).status).toBe(404);
      expect(
        (await segment.GET(get(`${url}/sitemap/catalogo.xml`), params)).status,
      ).toBe(404);
    }
    expect((await index.GET(get("https://otro.example/sitemap.xml"))).status).toBe(404);
  });

  it("tienda activada: índice con sus segmentos y URLs con su host", async () => {
    const index = await import("@/app/sitemap.xml/route");
    const segment = await import("@/app/sitemap/[segmento]/route");
    const xml = await (
      await index.GET(get("https://este.tienda.example/sitemap.xml"))
    ).text();
    expect(xml).toMatch(/https:\/\/este\.tienda\.example\/sitemap\/catalogo\.xml/);
    expect(xml).not.toMatch(/blog\.xml/);
    const blog = await segment.GET(
      get("https://este.tienda.example/sitemap/blog.xml"),
      {
        params: Promise.resolve({ segmento: "blog.xml" }),
      },
    );
    expect(blog.status).toBe(404);
    const catalog = await segment.GET(
      get("https://este.tienda.example/sitemap/catalogo.xml"),
      {
        params: Promise.resolve({ segmento: "catalogo.xml" }),
      },
    );
    const body = await catalog.text();
    expect(body).toMatch(/https:\/\/este\.tienda\.example\/products\/vela/);
    expect(body).not.toMatch(/https:\/\/tienda\.example/);
  });
});

describe("llms.txt, indexnow.txt y security.txt", () => {
  it("host cerrado y tienda sin activar → 404", async () => {
    const llms = await import("@/app/llms.txt/route");
    const indexnow = await import("@/app/indexnow.txt/route");
    const security = await import("@/app/.well-known/security.txt/route");
    vi.stubEnv("INDEXNOW_KEY", "clave-de-prueba-123456");
    for (const host of ["sur", "norte"]) {
      const url = `https://${host}.tienda.example`;
      expect((await llms.GET(get(`${url}/llms.txt`))).status).toBe(404);
      expect(indexnow.GET(get(`${url}/indexnow.txt`)).status).toBe(404);
    }
    expect(
      (await security.GET(get("https://sur.tienda.example/.well-known/security.txt")))
        .status,
    ).toBe(404);
    // El principal sigue publicando la clave.
    expect(indexnow.GET(get("https://tienda.example/indexnow.txt")).status).toBe(200);
  });
});

describe("IndexNow", () => {
  it("con mapa, solo se anuncian los productos marcados por WordPress", async () => {
    const { productAnnounceable } = await import("@/lib/seo/indexnow");
    expect(
      productAnnounceable(JSON.stringify({ slug: "vela", hwe_announce: true })),
    ).toBe(true);
    expect(
      productAnnounceable(JSON.stringify({ slug: "vela", hwe_announce: false })),
    ).toBe(false);
    expect(productAnnounceable(JSON.stringify({ slug: "vela" }))).toBe(false);
    expect(productAnnounceable("{roto")).toBe(false);
  });

  it("sin mapa, todo se anuncia como siempre", async () => {
    const { productAnnounceable } = await import("@/lib/seo/indexnow");
    expect(productAnnounceable(JSON.stringify({ slug: "vela" }), {})).toBe(true);
  });

  it("un producto no anunciable no llega al envío", async () => {
    vi.stubEnv("INDEXNOW_KEY", "clave-de-prueba-123456");
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { notifyProductChange, flushIndexNowForTests } =
      await import("@/lib/seo/indexnow");
    await notifyProductChange(JSON.stringify({ slug: "oculto", hwe_announce: false }));
    await flushIndexNowForTests();
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
