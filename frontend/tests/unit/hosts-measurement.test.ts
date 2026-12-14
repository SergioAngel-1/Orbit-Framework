import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ErrorEvent } from "@sentry/core";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  Medición por ámbito (tiendas por host, P6): un pedido de un host cerrado,
//  pagado y confirmado, no llama a Meta ni al aviso externo; Sentry no recibe el
//  host ni la ruta de un host cerrado; la CSP del cerrado no lleva analítica.
// ============================================================================

const credentials = vi.fn();
vi.mock("@/lib/analytics/meta-capi-credentials", () => ({
  getMetaCapiCredentials: credentials,
}));
vi.mock("@/lib/config", () => ({ getSiteConfig: vi.fn() }));
vi.mock("@/lib/woocommerce/client", () => ({ wcFetch: vi.fn() }));
vi.mock("@/lib/analytics/consent-ledger", () => ({ consentStillValid: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/redis/client", () => ({ getRedis: () => null }));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    oeste: { hosts: ["oeste.tienda.example"], class: "store", measurement: false },
    sur: { hosts: ["sur.tienda.example"], class: "closed" },
  },
});

const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));

beforeEach(() => {
  vi.stubEnv("HWE_HOSTS", MAP);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  credentials.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("predicado de medición", () => {
  it("principal sí; tienda según su ajuste; cerrado y desconocido, no", async () => {
    const { measurementAllowed, orderScope } = await import("@/lib/hosts/measurement");
    expect(measurementAllowed(null)).toBe(true);
    expect(measurementAllowed("norte")).toBe(true);
    expect(measurementAllowed("oeste")).toBe(false);
    expect(measurementAllowed("sur")).toBe(false);
    expect(measurementAllowed("fantasma")).toBe(false);
    expect(orderScope({ hwe_scope: "sur" })).toBe("sur");
    expect(orderScope({ hwe_scope: "" })).toBeNull();
    expect(orderScope({})).toBeNull();
  });
});

describe("compras del servidor", () => {
  const paidOrder = (scope: string) =>
    ({
      id: 9,
      status: "processing",
      date_paid: "2026-12-08T10:00:00",
      total: "100",
      currency: "COP",
      meta_data: [{ key: "_hwe_tracking", value: { consent: true } }],
      hwe_scope: scope,
    }) as never;

  it("un pedido del host cerrado no llega a Meta", async () => {
    const { sendPurchaseToMeta } = await import("@/lib/analytics/meta-capi");
    expect(await sendPurchaseToMeta(paidOrder("sur"))).toBe("no_consent");
    expect(credentials).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("un pedido del host cerrado no se avisa fuera", async () => {
    vi.stubEnv("ORDER_NOTIFICATION_WEBHOOK_URL", "https://avisos.example/hook");
    const { dispatchOrderEffects } = await import("@/lib/woocommerce/order-events");
    await dispatchOrderEffects({
      event: "order.updated",
      orderId: 9,
      status: "processing",
      previousStatus: "pending",
      payload: { id: 9, hwe_scope: "sur" },
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await dispatchOrderEffects({
      event: "order.updated",
      orderId: 10,
      status: "processing",
      previousStatus: "pending",
      payload: { id: 10, hwe_scope: "" },
    });
    expect(fetchMock).toHaveBeenCalled();
  });

  it("el checkout no guarda seguimiento en un ámbito sin medición y usa la base del ámbito", () => {
    const source = readFileSync(
      join(process.cwd(), "src/app/api/store/checkout/route.ts"),
      "utf8",
    );
    expect(source).toMatch(
      /if \(!measurementAllowed\(currentScope\(\)\)\) return \{ consent: false \}/,
    );
    expect(source).toMatch(/configForScope\(config, currentScope\(\)\)\.brand\.url/);
  });
});

describe("Sentry", () => {
  it("un evento de un host cerrado pierde host, ruta y migas", async () => {
    const { beforeSend, CLOSED_HOST_URL } =
      await import("@/lib/observability/sentry-privacy");
    const event = beforeSend({
      type: undefined,
      request: { url: "https://sur.tienda.example/products/secreto", method: "GET" },
      transaction: "/products/secreto",
      breadcrumbs: [{ message: "navegó a /products/secreto" }],
    } as ErrorEvent);
    expect(event.request?.url).toBe(CLOSED_HOST_URL);
    expect(event.transaction).toBe("[closed-host]");
    expect(event.breadcrumbs).toEqual([]);
    expect(JSON.stringify(event)).not.toMatch(/sur\.tienda|secreto/);
  });

  it("un evento del principal conserva su ruta", async () => {
    const { beforeSend } = await import("@/lib/observability/sentry-privacy");
    const event = beforeSend({
      type: undefined,
      request: { url: "https://tienda.example/products/vela" },
    } as ErrorEvent);
    expect(event.request?.url).toBe("https://tienda.example/products/vela");
  });

  it("/monitoring no reenvía nada a Sentry desde el host cerrado", async () => {
    // El GET del DSN no lee la petición (invariante del núcleo); el SDK del navegador
    // solo envía por este túnel del propio origen, así que basta con que el POST calle.
    const { POST } = await import("@/app/monitoring/route");
    const post = await POST(
      new Request("https://sur.tienda.example/monitoring", {
        method: "POST",
        headers: { host: "sur.tienda.example", "content-type": "text/plain" },
        body: '{"dsn":"https://k@o1.ingest.sentry.io/1"}\n',
      }),
    );
    expect(post.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("CSP del host cerrado", () => {
  it("no autoriza ningún origen de analítica", async () => {
    const { closedHostCsp } = await import("@/lib/hosts/closed-csp");
    const { analyticsCspHosts } = await import("../../csp-analytics.mjs");
    const policy = closedHostCsp({ NODE_ENV: "production" });
    const analytics = analyticsCspHosts({});
    const hosts = [...analytics.script, ...analytics.connect, ...analytics.img];
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) expect(policy).not.toContain(host);
  });

  it("el proxy la pone en las respuestas del host cerrado", async () => {
    const { proxy } = await import("@/proxy");
    const { NextRequest } = await import("next/server");
    const res = await proxy(new NextRequest(new URL("https://sur.tienda.example/")));
    const { closedHostCsp } = await import("@/lib/hosts/closed-csp");
    expect(res.headers.get("content-security-policy")).toBe(closedHostCsp());
    const main = await proxy(new NextRequest(new URL("https://tienda.example/")));
    expect(main.headers.get("content-security-policy")).toBeNull();
  });
});

describe("Sentry: errores de petición del servidor en un host cerrado", () => {
  it("quita la ruta de extra.path (onRequestError) y el host", async () => {
    const { beforeSend } = await import("@/lib/observability/sentry-privacy");
    const event = beforeSend({
      type: undefined,
      extra: { path: "/products/x", method: "GET", host: "sur.tienda.example" },
    } as ErrorEvent);
    expect(event.extra).toEqual({ path: "[closed-host]", method: "GET" });
    expect(JSON.stringify(event)).not.toMatch(/products\/x|sur\.tienda/);
  });

  it("en el principal conserva la ruta", async () => {
    const { beforeSend } = await import("@/lib/observability/sentry-privacy");
    const event = beforeSend({
      type: undefined,
      extra: { path: "/products/x", host: "tienda.example" },
    } as ErrorEvent);
    expect((event.extra as { path: string }).path).toBe("/products/x");
  });
});
