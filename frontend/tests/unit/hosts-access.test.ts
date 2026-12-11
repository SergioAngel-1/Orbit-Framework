import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================================
//  Acceso por concesión, lado BFF (P8):
//    - en una tienda con acceso, el catálogo se lee con el JWT del cliente y sin
//      caché compartida; en una pública y en el principal, con su caché (ISR);
//    - la caché de precios públicos va por ámbito (el principal, con sus claves);
//    - /api/access: ámbito sacado del Host, sesión obligatoria para solicitar.
// ============================================================================

const getSession = vi.fn();
vi.mock("@/lib/auth/session", () => ({ getSession: () => getSession() }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/api/guard", () => ({ guardMutation: vi.fn(async () => null) }));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    sur: { hosts: ["sur.tienda.example"], class: "closed", access: true },
  },
});

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubEnv("HWE_HOSTS", MAP);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  getSession.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function graphqlOk() {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
}

describe("lecturas del catálogo en una tienda", () => {
  it("con acceso: JWT del cliente y sin caché compartida", async () => {
    graphqlOk();
    getSession.mockResolvedValue({ token: "jwt-cliente", userId: 7 });
    const { runInStore } = await import("@/lib/hosts/scope-session");
    const { fetchGraphQL } = await import("@/lib/graphql-client");
    await runInStore("sur", () =>
      fetchGraphQL("{ ok }", { revalidate: 300, tags: ["products"] }),
    );
    const init = fetchMock.mock.calls[0][1] as RequestInit & { next?: unknown };
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer jwt-cliente");
    expect(headers["X-HWE-Scope"]).toBe("sur");
    expect(init.cache).toBe("no-store");
    expect(init.next).toBeUndefined();
  });

  it("pública: sin sesión ni Authorization, con su caché (ISR)", async () => {
    graphqlOk();
    const { runInStore } = await import("@/lib/hosts/scope-session");
    const { fetchGraphQL } = await import("@/lib/graphql-client");
    await runInStore("norte", () => fetchGraphQL("{ ok }", { revalidate: 300 }));
    expect(getSession).not.toHaveBeenCalled();
    const init = fetchMock.mock.calls[0][1] as RequestInit & {
      next?: { revalidate?: number };
    };
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(init.next?.revalidate).toBe(300);
  });
});

describe("Route Handlers de una tienda con acceso (búsqueda, listados)", () => {
  it("withHostScope lee el catálogo con el JWT del cliente y sin caché compartida", async () => {
    graphqlOk();
    getSession.mockResolvedValue({ token: "jwt-cliente", userId: 7 });
    const { withHostScope } = await import("@/lib/hosts/route");
    const { fetchGraphQL } = await import("@/lib/graphql-client");
    const handler = withHostScope(async (request: Request) => {
      expect(request.headers.get("host")).toBe("sur.tienda.example");
      await fetchGraphQL("{ ok }", { revalidate: 300 });
      return new Response("ok");
    });
    await handler(
      new Request("https://sur.tienda.example/api/store/products?search=x", {
        headers: { host: "sur.tienda.example" },
      }),
    );
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer jwt-cliente",
    );
    expect(init.cache).toBe("no-store");
  });

  it("en una tienda sin acceso no se consulta la sesión", async () => {
    graphqlOk();
    const { withHostScope } = await import("@/lib/hosts/route");
    const handler = withHostScope(
      async (request: Request) => new Response(request.headers.get("host")),
    );
    await handler(
      new Request("https://norte.tienda.example/api/store/products", {
        headers: { host: "norte.tienda.example" },
      }),
    );
    expect(getSession).not.toHaveBeenCalled();
  });
});

describe("caché de precios públicos por ámbito", () => {
  it("una tienda no recibe lo que cacheó el principal", async () => {
    vi.resetModules();
    const { cachedPublicPrices, resetPublicPriceCache } =
      await import("@/lib/memberships/public-prices-cache");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    resetPublicPriceCache();
    const price = { id: 9, regular: "10", price: "10", member_price: "9", percent: 10 };
    const load = vi.fn(
      async (ids: readonly number[]) =>
        new Map(ids.map((id) => [id, { ...price, id }])),
    );
    await cachedPublicPrices([9], load);
    expect(load).toHaveBeenCalledTimes(1);
    await cachedPublicPrices([9], load);
    expect(load).toHaveBeenCalledTimes(1);
    await runWithScope("sur", () => cachedPublicPrices([9], load));
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("/api/access", () => {
  function req(host: string, init: RequestInit = {}) {
    return new Request(`https://${host}/api/access`, {
      ...init,
      headers: { host, "content-type": "application/json", ...(init.headers ?? {}) },
    });
  }

  it("no existe en el sitio principal", async () => {
    const { GET } = await import("@/app/api/access/route");
    expect((await GET(req("tienda.example"))).status).toBe(404);
  });

  it("devuelve el estado de la tienda del Host con el usuario de la sesión", async () => {
    getSession.mockResolvedValue({ token: "jwt", userId: 7 });
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          scope: "sur",
          requirement: "grant",
          approval: "manual",
          fields: ["birthdate", "declaration"],
          signed_in: true,
          status: "rejected",
          reason: "Datos incompletos",
        }),
        { status: 200 },
      ),
    );
    const { GET } = await import("@/app/api/access/route");
    const res = await GET(req("sur.tienda.example"));
    expect(res.status).toBe(200);
    expect((await res.json()).reason).toBe("Datos incompletos");
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/wp-json/hwe/v1/access/sur?user_id=7",
    );
  });

  it("solicitar exige sesión y valida los datos", async () => {
    const { POST } = await import("@/app/api/access/route");
    getSession.mockResolvedValue(null);
    const anon = await POST(req("sur.tienda.example", { method: "POST", body: "{}" }));
    expect(anon.status).toBe(401);

    getSession.mockResolvedValue({ token: "jwt", userId: 7 });
    const bad = await POST(
      req("sur.tienda.example", {
        method: "POST",
        body: JSON.stringify({ birthdate: "ayer" }),
      }),
    );
    expect(bad.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
