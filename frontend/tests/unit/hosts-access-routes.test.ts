import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================================
//  Rutas del BFF en una tienda con acceso por concesión (revisión de L0-B, ronda 2):
//    - la lista de deseos (`/api/store/products?include=`) y «volver a pedir» leen
//      `wc/v3` con las claves de Woo, que WordPress evalúa como anónimas: el BFF
//      manda el id del cliente de la sesión (`X-HWE-Access-User`), que WordPress
//      solo cree con el secreto interno;
//    - con sesión o en una tienda con acceso, la respuesta no se cachea en público.
//  Handlers reales: solo se simulan la sesión, la configuración, el límite y la red.
// ============================================================================

const session = vi.hoisted(() => ({
  value: null as null | { token: string; userId: number },
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => session.value,
  requireSession: async () => {
    if (!session.value) throw new Error("sin sesión");
    return session.value;
  },
}));
vi.mock("@/lib/config", () => ({
  getSiteConfig: vi.fn(async () => ({
    ecommerce: { wishlist_enabled: true, search_enabled: true },
  })),
}));
vi.mock("@/lib/security/rate-limit", () => ({
  rateLimit: vi.fn(async () => ({
    success: true,
    remaining: 10,
    retryAfter: 0,
    limit: 60,
  })),
}));
vi.mock("@/lib/catalog/products", () => ({
  getProducts: vi.fn(async () => ({
    products: [],
    pageInfo: { hasNextPage: false, endCursor: null },
  })),
}));
vi.mock("@/lib/api/guard", () => ({ guardMutation: vi.fn(async () => null) }));
vi.mock("@/lib/woocommerce/cart-session", () => ({
  getCartRequestAuth: vi.fn(async () => ({ cartToken: null, authToken: "jwt" })),
}));
vi.mock("@/lib/woocommerce/cart-cookie", () => ({
  writeCartToken: vi.fn(async () => {}),
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    sur: { hosts: ["sur.tienda.example"], class: "closed", access: true },
  },
});

const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("HWE_HOSTS", MAP);
  vi.stubEnv("WC_API_URL", "http://wordpress/wp-json/wc/v3");
  vi.stubEnv("WC_CONSUMER_KEY", "ck_prueba");
  vi.stubEnv("WC_CONSUMER_SECRET", "cs_prueba");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  session.value = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function wcCall(path: string) {
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes(path));
  return call
    ? (call[1] as RequestInit & { headers: Record<string, string> })
    : undefined;
}

const get = (host: string, query: string) =>
  new Request(`https://${host}/api/store/products${query}`, { headers: { host } });

describe("lista de deseos en una tienda con acceso", () => {
  it("lee wc/v3 con el cliente de la sesión y no se cachea en público", async () => {
    session.value = { token: "jwt", userId: 7 };
    fetchMock.mockResolvedValue(json([]));
    const { GET } = await import("@/app/api/store/products/route");
    const res = await GET(get("sur.tienda.example", "?include=20"));
    expect(res.status).toBe(200);
    expect(wcCall("/products")?.headers["X-HWE-Access-User"]).toBe("7");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("en una tienda sin acceso no manda cliente", async () => {
    fetchMock.mockResolvedValue(json([]));
    const { GET } = await import("@/app/api/store/products/route");
    await GET(get("norte.tienda.example", "?include=20"));
    expect(wcCall("/products")?.headers["X-HWE-Access-User"]).toBeUndefined();
  });
});

describe("Cache-Control del listado", () => {
  it("tienda con acceso: private, no-store", async () => {
    session.value = { token: "jwt", userId: 7 };
    const { GET } = await import("@/app/api/store/products/route");
    const res = await GET(get("sur.tienda.example", "?search=x"));
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("principal: pública como siempre", async () => {
    const { GET } = await import("@/app/api/store/products/route");
    const res = await GET(get("tienda.example", ""));
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=300");
  });
});

describe("volver a pedir en una tienda con acceso", () => {
  it("lee los productos con el cliente de la sesión", async () => {
    session.value = { token: "jwt", userId: 7 };
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes("/orders/5")) {
        return json({
          id: 5,
          customer_id: 7,
          line_items: [{ product_id: 20, variation_id: 0, quantity: 1, name: "x" }],
        });
      }
      if (u.includes("/wc/v3/products")) return json([]);
      return json({ items: [], items_count: 0 });
    });
    const { POST } = await import("@/app/api/store/orders/[id]/reorder/route");
    await POST(
      new Request("https://sur.tienda.example/api/store/orders/5/reorder", {
        method: "POST",
        headers: { host: "sur.tienda.example" },
      }),
      { params: Promise.resolve({ id: "5" }) },
    );
    expect(wcCall("/wc/v3/products")?.headers["X-HWE-Access-User"]).toBe("7");
  });
});
