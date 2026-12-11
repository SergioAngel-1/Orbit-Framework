import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================================
//  Datos de compra aislados por DEFECTO (revisión de L0-A): con tiendas por host,
//  toda lectura de pedidos o clientes por wc/v3 lleva el ámbito del Host aunque la
//  llame una página (la cuenta) fuera de un Route Handler envuelto. Solo un
//  contexto explícito de servidor a servidor (`runUnscoped`) lo ve todo.
// ============================================================================

let host = "tienda.example";
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host }),
}));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: { norte: { hosts: ["norte.tienda.example"], class: "store" } },
});

const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("HWE_HOSTS", MAP);
  vi.stubEnv("WC_CONSUMER_KEY", "ck_prueba");
  vi.stubEnv("WC_CONSUMER_SECRET", "cs_prueba");
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () =>
      new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function sent(): Record<string, string> {
  return fetchMock.mock.calls[0][1].headers as Record<string, string>;
}

describe("lecturas privadas de wc/v3 sin contexto", () => {
  it("los pedidos que lee una página de la cuenta en una tienda van aislados en su ámbito", async () => {
    host = "norte.tienda.example";
    const { wcFetch } = await import("@/lib/woocommerce/client");
    await wcFetch("/orders", { query: { customer: 7 } });
    expect(sent()["X-HWE-Scope"]).toBe("norte");
    expect(sent()["X-HWE-Scope-Isolation"]).toBe("1");
  });

  it("en el principal, aislados en el principal (no ve los pedidos de las tiendas)", async () => {
    host = "tienda.example";
    const { wcFetch } = await import("@/lib/woocommerce/client");
    await wcFetch("/customers/7");
    expect(sent()["X-HWE-Scope"]).toBeUndefined();
    expect(sent()["X-HWE-Scope-Isolation"]).toBe("1");
  });

  it("un webhook (runUnscoped) lo ve todo", async () => {
    const { wcFetch } = await import("@/lib/woocommerce/client");
    const { runUnscoped } = await import("@/lib/hosts/scope-context");
    await runUnscoped(() => wcFetch("/orders/5"));
    expect(sent()["X-HWE-Scope-Isolation"]).toBeUndefined();
  });

  it("los productos no se aíslan, y sin mapa nada cambia", async () => {
    const { wcFetch } = await import("@/lib/woocommerce/client");
    await wcFetch("/products/5");
    expect(sent()["X-HWE-Scope-Isolation"]).toBeUndefined();
    vi.unstubAllEnvs();
    vi.stubEnv("WC_CONSUMER_KEY", "ck_prueba");
    vi.stubEnv("WC_CONSUMER_SECRET", "cs_prueba");
    fetchMock.mockClear();
    await wcFetch("/orders");
    expect(sent()["X-HWE-Scope-Isolation"]).toBeUndefined();
  });

  it("la lista de pedidos de la cuenta (lib/account/data) va aislada", async () => {
    host = "norte.tienda.example";
    vi.doMock("@/lib/auth/session", () => ({
      requireSession: async () => ({ userId: 7, token: "jwt" }),
      getSession: async () => ({ userId: 7, token: "jwt" }),
    }));
    const { getCustomerOrders } = await import("@/lib/account/data");
    await getCustomerOrders();
    expect(sent()["X-HWE-Scope"]).toBe("norte");
    expect(sent()["X-HWE-Scope-Isolation"]).toBe("1");
  });
});
