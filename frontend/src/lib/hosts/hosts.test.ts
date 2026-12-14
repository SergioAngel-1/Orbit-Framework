import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeHost, parseHostMap, resolveHost, scopeSettings } from "./map";
import { configForScope, scopeOrigin } from "./base-url";
import { pathMatches, storeApiAllowed, storePageAllowed } from "./routes";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  Tiendas por host: el mapa, la resolución, las listas blancas y la URL base.
// ============================================================================

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: {
      hosts: ["norte.tienda.example", "n.tienda.example"],
      class: "store",
      sitemap: true,
    },
    sur: {
      hosts: ["sur.tienda.example"],
      class: "closed",
      sitemap: true,
      measurement: true,
    },
  },
});
const ENV = { HWE_HOSTS: MAP, ALLOWED_ORIGIN: "https://tienda.example" };

describe("parseHostMap", () => {
  it("sin variable, apagado y sin problemas", () => {
    expect(parseHostMap(undefined)).toEqual({ map: null, problems: [] });
    expect(parseHostMap("  ")).toEqual({ map: null, problems: [] });
  });

  it("valida y aplica los valores por defecto", () => {
    const { map, problems } = parseHostMap(MAP);
    expect(problems).toEqual([]);
    expect(map?.scopes.norte).toMatchObject({
      class: "store",
      sitemap: true,
      llms: false,
      measurement: true,
      access: false,
    });
    // Un host cerrado nunca tiene sitemap ni medición, aunque se pidan.
    expect(map?.scopes.sur).toMatchObject({
      class: "closed",
      sitemap: false,
      measurement: false,
    });
  });

  it("rechaza ids, clases y hosts inválidos o repetidos", () => {
    const bad = parseHostMap(
      JSON.stringify({
        main: ["tienda.example"],
        scopes: {
          Mal: { hosts: ["a.example"], class: "store" },
          ok: { hosts: ["https://b.example", "tienda.example"], class: "store" },
          otra: { hosts: ["c.example"], class: "abierta" },
        },
      }),
    );
    expect(bad.map).toBeNull();
    expect(bad.problems.join("\n")).toMatch(/Mal/);
    expect(bad.problems.join("\n")).toMatch(/https:\/\/b\.example/);
    expect(bad.problems.join("\n")).toMatch(/dos veces/);
    expect(bad.problems.join("\n")).toMatch(/otra/);
  });

  it("JSON inválido o sin hosts principales", () => {
    expect(parseHostMap("{").problems).toHaveLength(1);
    expect(parseHostMap(JSON.stringify({ main: [] })).problems[0]).toMatch(/main/);
  });
});

describe("resolveHost", () => {
  it("normaliza puerto, mayúsculas y punto final", () => {
    expect(normalizeHost("Norte.Tienda.Example:443")).toBe("norte.tienda.example");
    expect(normalizeHost("tienda.example.")).toBe("tienda.example");
    expect(normalizeHost("")).toBeNull();
  });

  it("apagado: todo es el principal", () => {
    expect(resolveHost("cualquiera.example", {})).toEqual({
      enabled: false,
      known: true,
      scope: null,
    });
  });

  it("encendido: principal, tienda o desconocido", () => {
    expect(resolveHost("tienda.example", ENV)).toMatchObject({
      known: true,
      scope: null,
    });
    expect(resolveHost("n.tienda.example:8443", ENV)).toMatchObject({
      known: true,
      scope: "norte",
    });
    expect(resolveHost("otro.example", ENV)).toMatchObject({
      enabled: true,
      known: false,
    });
    expect(resolveHost(null, ENV)).toMatchObject({ known: false });
    expect(scopeSettings("sur", ENV)?.class).toBe("closed");
    expect(scopeSettings("nada", ENV)).toBeNull();
  });

  it("un mapa mal formado deja todos los hosts como desconocidos", () => {
    expect(resolveHost("tienda.example", { HWE_HOSTS: "[]" })).toMatchObject({
      enabled: true,
      known: false,
    });
  });
});

describe("listas blancas", () => {
  it("pathMatches casa por tramo; `/` solo consigo misma", () => {
    expect(pathMatches("/", "/")).toBe(true);
    expect(pathMatches("/blog", "/")).toBe(false);
    expect(pathMatches("/products/vela", "/products")).toBe(true);
    expect(pathMatches("/products-old", "/products")).toBe(false);
    expect(pathMatches("/api/store/cart", "/api/store/")).toBe(true);
  });

  it("páginas y BFF por defecto", () => {
    expect(storePageAllowed("store", "/checkout/return")).toBe(true);
    expect(storePageAllowed("store", "/blog")).toBe(false);
    expect(storeApiAllowed("store", "/api/store/orders/7")).toBe(true);
    expect(storeApiAllowed("store", "/api/instance/x")).toBe(false);
    expect(storeApiAllowed("closed", "/api/og")).toBe(false);
    expect(storeApiAllowed("store", "/api/og")).toBe(true);
  });
});

describe("URL base por ámbito", () => {
  it("el origen canónico es el primer host, con el esquema del principal", () => {
    expect(scopeOrigin("norte", ENV)).toBe("https://norte.tienda.example");
    expect(scopeOrigin(null, ENV)).toBeNull();
    expect(
      scopeOrigin("norte", { ...ENV, ALLOWED_ORIGIN: "http://tienda.example" }),
    ).toBe("http://norte.tienda.example");
  });

  it("configForScope sustituye brand.url solo en una tienda", () => {
    const config = { brand: { url: "https://tienda.example", name: "Tienda" } };
    expect(configForScope(config, null, ENV)).toBe(config);
    expect(configForScope(config, "norte", ENV).brand).toEqual({
      url: "https://norte.tienda.example",
      name: "Tienda",
    });
  });
});

describe("cabecera de ámbito hacia WordPress", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(
      async () =>
        new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("WC_STORE_API_URL", "http://wordpress/wp-json/wc/store/v1");
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function sentHeaders(): Record<string, string> {
    return fetchMock.mock.calls[0][1].headers as Record<string, string>;
  }

  it("el principal no manda la cabecera; una tienda sí", async () => {
    const { storeFetch } = await import("@/lib/woocommerce/store-client");
    const { runWithScope } = await import("./scope-context");
    await storeFetch("/cart");
    expect(sentHeaders()["X-HWE-Scope"]).toBeUndefined();

    fetchMock.mockClear();
    await runWithScope("norte", () => storeFetch("/cart"));
    expect(sentHeaders()["X-HWE-Scope"]).toBe("norte");
  });

  it("wpFetch no deja que el llamador elija el ámbito", async () => {
    const { wpFetch } = await import("@/lib/wordpress/internal-fetch");
    const { runWithScope } = await import("./scope-context");
    await runWithScope("norte", () =>
      wpFetch("/wp-json/x", { headers: { "X-HWE-Scope": "sur" } }),
    );
    const headers = sentHeaders();
    expect(headers["X-HWE-Scope"]).toBe("norte");
  });
});

describe("segmento interno reservado", () => {
  it("el árbol de las tiendas está entre los tramos reservados del núcleo", async () => {
    const { HOST_SCOPE_SEGMENT } = await import("./routes");
    const { CORE_ROOT_SEGMENTS } = await import("@/lib/landings/core-segments");
    expect(CORE_ROOT_SEGMENTS).toContain(HOST_SCOPE_SEGMENT);
  });
});
