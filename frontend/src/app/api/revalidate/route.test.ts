import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { notifyProductChange } from "@/lib/seo/indexnow";
import { rateLimit } from "@/lib/security/rate-limit";
import { logger } from "@/lib/observability/logger";
import {
  clearSentryDsnCache,
  refreshServerSentryDsn,
} from "@/lib/observability/sentry-server-dsn";
import { POST } from "./route";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  POST /api/revalidate.
//
//  Dos firmas (WooCommerce en base64, HWE Control Center en hex con `sha256=`)
//  que ahora pasan por el mismo `verifyHmacSignature`, y un rate-limit por IP
//  ANTES de leer el cuerpo: sin él, cualquiera podía martillear el endpoint
//  (HMAC + log por petición) sin coste.
// ============================================================================

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("@/lib/seo/indexnow", () => ({ notifyProductChange: vi.fn() }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: vi.fn() }));
vi.mock("@/lib/observability/sentry-server-dsn", () => ({
  clearSentryDsnCache: vi.fn(),
  refreshServerSentryDsn: vi.fn(async () => null),
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const WC_SECRET = "wc-secret-de-prueba";
const HWE_SECRET = "hwe-secret-de-prueba-suficientemente-largo";

const hmac = (body: string, secret: string, enc: "hex" | "base64") =>
  crypto.createHmac("sha256", secret).update(body).digest(enc);

function request(body: string, headers: Record<string, string>) {
  return new Request("https://tienda.example/api/revalidate", {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.7", ...headers },
    body,
  });
}

const saved = {
  wc: process.env.WC_WEBHOOK_SECRET,
  hwe: process.env.HWE_REVALIDATION_SECRET,
};
beforeEach(() => {
  vi.clearAllMocks();
  process.env.WC_WEBHOOK_SECRET = WC_SECRET;
  process.env.HWE_REVALIDATION_SECRET = HWE_SECRET;
  vi.mocked(rateLimit).mockResolvedValue({
    success: true,
    remaining: 10,
    retryAfter: 0,
    limit: 120,
  });
});
afterEach(() => {
  for (const [key, value] of [
    ["WC_WEBHOOK_SECRET", saved.wc],
    ["HWE_REVALIDATION_SECRET", saved.hwe],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("firmas", () => {
  it("WooCommerce: una firma base64 válida revalida el catálogo", async () => {
    const body = '{"id":5}';

    const res = await POST(
      request(body, { "x-wc-webhook-signature": hmac(body, WC_SECRET, "base64") }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("products", "max");
    // IndexNow va después de responder, con el cuerpo del webhook.
    const task = vi.mocked(after).mock.calls.at(-1)?.[0] as () => unknown;
    await task();
    expect(notifyProductChange).toHaveBeenCalledWith(body);
  });

  it("HWE: una firma hex con prefijo válida revalida el tag pedido", async () => {
    const body = '{"tag":"banners"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("banners", "max");
  });

  it("HWE: guardar el Control Center (site-config) vacía y relee el DSN de Sentry", async () => {
    const body = '{"tag":"site-config"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(clearSentryDsnCache).toHaveBeenCalledTimes(1);
    expect(refreshServerSentryDsn).toHaveBeenCalledTimes(1);
  });

  it("HWE: otro tag no toca el DSN de Sentry", async () => {
    const body = '{"tag":"banners"}';

    await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(clearSentryDsnCache).not.toHaveBeenCalled();
  });

  it("HWE: el tag del módulo site-reviews es de los que revalida el núcleo", async () => {
    const body = '{"tag":"site-reviews"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("site-reviews", "max");
  });

  it("HWE: el tag del módulo coupon-rules también", async () => {
    const body = '{"tag":"coupons"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("coupons", "max");
  });

  it("HWE: el tag del módulo hwe-geo (paquetes de país)", async () => {
    const body = '{"tag":"geo"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("geo", "max");
  });

  it("HWE: el tag del módulo shipping (tarifas, extras y alcance del envío gratis)", async () => {
    const body = '{"tag":"shipping"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("shipping", "max");
  });

  it("HWE: el tag del módulo landings", async () => {
    const body = '{"tag":"landings"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith("landings", "max");
  });

  it.each([
    ["WooCommerce", { "x-wc-webhook-signature": "firma-falsa" }],
    ["HWE", { "x-hwe-signature": "sha256=deadbeef" }],
    ["HWE sin el prefijo", { "x-hwe-signature": hmac("{}", HWE_SECRET, "hex") }],
    ["ninguna cabecera de firma", {}],
  ])("una firma inválida (%s) es 401 y no revalida nada", async (_caso, headers) => {
    const res = await POST(request("{}", headers));

    expect(res.status).toBe(401);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("el ping de WooCommerce (sin firma, webhook_id=N) es 200 y no revalida nada", async () => {
    // Woo lo manda al guardar el webhook tras CADA entrega mientras `pending_delivery`
    // siga a 1, y solo lo baja con un 200: con 401 salía un `invalid_wc_signature`
    // unos milisegundos después de cada `revalidate.products`.
    const res = await POST(
      request("webhook_id=7", {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": "WooCommerce/10.4.0 Hookshot (WordPress/7.0)",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ping: true });
    expect(revalidateTag).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('HWE: `{"tag":"*"}` firmado revalida todas las etiquetas conocidas', async () => {
    // El calentado tras un despliegue (`warm-cache.sh`) lo manda antes de pedir las
    // rutas: las páginas prerenderizadas en el build sin WordPress salían vacías y
    // «frescas» durante toda su ventana de revalidación.
    const body = '{"tag":"*"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ revalidated: true, tag: "*" });
    for (const tag of [
      "site-config",
      "banners",
      "posts",
      "menus",
      "products",
      "landings",
    ]) {
      expect(revalidateTag).toHaveBeenCalledWith(tag, "max");
    }
    expect(json.tags).toEqual(vi.mocked(revalidateTag).mock.calls.map(([tag]) => tag));
    // Incluye `site-config`: se olvidan las credenciales y el DSN en memoria.
    expect(clearSentryDsnCache).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["sin firma", {}],
    ["con firma mala", { "x-hwe-signature": "sha256=deadbeef" }],
  ])('HWE: `{"tag":"*"}` %s es 401 y no revalida nada', async (_caso, headers) => {
    const res = await POST(request('{"tag":"*"}', headers));

    expect(res.status).toBe(401);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it('WooCommerce: un cuerpo `{"tag":"*"}` con su firma solo revalida el catálogo', async () => {
    const body = '{"tag":"*"}';

    const res = await POST(
      request(body, { "x-wc-webhook-signature": hmac(body, WC_SECRET, "base64") }),
    );

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledTimes(1);
    expect(revalidateTag).toHaveBeenCalledWith("products", "max");
  });

  it("un tag HWE no permitido es 400 aunque la firma sea válida", async () => {
    const body = '{"tag":"cualquier-cosa"}';

    const res = await POST(
      request(body, { "x-hwe-signature": `sha256=${hmac(body, HWE_SECRET, "hex")}` }),
    );

    expect(res.status).toBe(400);
    expect(revalidateTag).not.toHaveBeenCalled();
  });
});

describe("rate-limit", () => {
  it("se aplica por IP", async () => {
    const body = '{"id":5}';
    await POST(
      request(body, { "x-wc-webhook-signature": hmac(body, WC_SECRET, "base64") }),
    );

    expect(rateLimit).toHaveBeenCalledWith(
      expect.stringContaining("revalidate:203.0.113.7"),
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("superar el límite da 429 con Retry-After, antes de mirar la firma", async () => {
    vi.mocked(rateLimit).mockResolvedValue({
      success: false,
      remaining: 0,
      retryAfter: 42,
      limit: 120,
    });
    const body = '{"id":5}';

    const res = await POST(
      request(body, { "x-wc-webhook-signature": hmac(body, WC_SECRET, "base64") }),
    );

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(revalidateTag).not.toHaveBeenCalled();
  });
});
