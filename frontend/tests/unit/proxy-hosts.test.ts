import { afterEach, describe, expect, it, vi } from "vitest";

// ============================================================================
//  El proxy con tiendas por host (`HWE_HOSTS`, `lib/hosts/`).
//    - sin mapa: nada cambia (el árbol interno de las tiendas sí da 404);
//    - con mapa: host desconocido → 404; host de tienda → solo su lista blanca, y
//      sus páginas se reescriben al árbol interno `/hwe-scope/<idioma>/<ámbito>/…`;
//    - las rutas firmadas y la salud no dependen del host (las llama WordPress por
//      la red interna con `Host: frontend:3000`).
//  Se ejecuta el proxy REAL con `NextRequest`.
// ============================================================================

vi.mock("@/instance/registry", () => ({
  instanceRegistry: {
    revalidationTags: [],
    publicPaths: { "/products": "/productos" },
  },
}));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    sur: { hosts: ["sur.tienda.example"], class: "closed" },
  },
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function send(
  url: string,
  init: { method?: string; headers?: Record<string, string> } = {},
) {
  const { proxy } = await import("@/proxy");
  const { NextRequest } = await import("next/server");
  return proxy(new NextRequest(new URL(url), init));
}

describe("proxy sin mapa de hosts", () => {
  it("una página sigue igual", async () => {
    const res = await send("https://cualquiera.example/about");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).not.toContain("hwe-scope");
  });

  it("el árbol interno de las tiendas no se sirve por su URL", async () => {
    expect((await send("https://tienda.example/hwe-scope/norte")).status).toBe(404);
    expect(
      (await send("https://tienda.example/hwe-scope/es/norte/products/x")).status,
    ).toBe(404);
    expect(
      (await send("https://tienda.example/en/hwe-scope/norte/products/x")).status,
    ).toBe(404);
  });
});

describe("proxy con mapa de hosts", () => {
  it("un host desconocido responde 404 (páginas y API)", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const page = await send("https://otro.example/");
    expect(page.status).toBe(404);
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
    expect((await send("https://otro.example/api/store/cart")).status).toBe(404);
  });

  it("un mapa mal formado falla cerrado", async () => {
    vi.stubEnv("HWE_HOSTS", "{no-json");
    expect((await send("https://tienda.example/")).status).toBe(404);
  });

  it("el host principal se sirve como siempre", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const res = await send("https://tienda.example/productos/vela");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toBe(
      "https://tienda.example/es/products/vela",
    );
  });

  it("el host principal no sirve el árbol de una tienda", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    expect((await send("https://tienda.example/hwe-scope/sur/products/x")).status).toBe(
      404,
    );
  });

  it("una tienda reescribe al árbol interno, con su ámbito y su idioma", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const home = await send("https://norte.tienda.example/");
    expect(home.headers.get("x-middleware-rewrite")).toBe(
      "https://norte.tienda.example/hwe-scope/es/norte",
    );
    const product = await send("https://norte.tienda.example/en/productos/vela");
    expect(product.headers.get("x-middleware-rewrite")).toBe(
      "https://norte.tienda.example/hwe-scope/en/norte/products/vela",
    );
  });

  it("una tienda no sirve el árbol de otra ni páginas fuera de su lista", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    expect((await send("https://norte.tienda.example/hwe-scope/sur")).status).toBe(404);
    expect((await send("https://norte.tienda.example/blog")).status).toBe(404);
    expect((await send("https://sur.tienda.example/about")).status).toBe(404);
  });

  it("una tienda redirige su ruta interna a la pública en su propio host", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const res = await send("https://norte.tienda.example/products/vela");
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      "https://norte.tienda.example/productos/vela",
    );
  });

  it("el BFF de una tienda solo atiende su lista", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    expect((await send("https://norte.tienda.example/api/store/cart")).status).toBe(
      200,
    );
    expect(
      (await send("https://norte.tienda.example/api/instance/buscar")).status,
    ).toBe(404);
    expect(
      (await send("https://norte.tienda.example/api/loyalty/summary")).status,
    ).toBe(404);
    expect((await send("https://norte.tienda.example/api/og")).status).toBe(200);
    // Un host cerrado no publica tarjetas ni iconos con la marca del principal.
    expect((await send("https://sur.tienda.example/api/og")).status).toBe(404);
    expect((await send("https://sur.tienda.example/api/icon")).status).toBe(404);
  });

  it("las rutas firmadas y la salud no dependen del host", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const revalidate = await send("http://frontend:3000/api/revalidate", {
      method: "POST",
    });
    expect(revalidate.status).not.toBe(404);
    expect((await send("http://frontend:3000/api/health/live")).status).toBe(200);
  });

  it("en una tienda no se captura el código de referido", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const res = await send("https://norte.tienda.example/?ref=ABC123");
    expect(res.cookies.get("hwe_ref")).toBeUndefined();
  });
});

describe("ámbito de un Route Handler (rutas con punto incluidas)", () => {
  it("sale del Host y no de una cabecera de la petición", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const { scopeOfRequest } = await import("@/lib/hosts/route");
    // `/api/store/orders/12.0/reorder` no pasa por el proxy (matcher): el handler
    // resuelve el ámbito con el Host, así que la cabecera falsa no cuenta.
    const forged = new Request("https://tienda.example/api/store/orders/12.0/reorder", {
      method: "POST",
      headers: { host: "tienda.example", "x-hwe-scope": "sur" },
    });
    expect(scopeOfRequest(forged)).toBeNull();
    const store = new Request(
      "https://norte.tienda.example/api/store/orders/12.0/reorder",
      {
        method: "POST",
        headers: { host: "norte.tienda.example" },
      },
    );
    expect(scopeOfRequest(store)).toBe("norte");
  });

  it("un host desconocido se trata como el principal (no ve nada más)", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const { scopeOfRequest } = await import("@/lib/hosts/route");
    const req = new Request("https://otro.example/api/media/x.jpg", {
      headers: { host: "otro.example" },
    });
    expect(scopeOfRequest(req)).toBeNull();
  });

  it("withHostScope ejecuta el handler con el ámbito de su Host", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const { withHostScope } = await import("@/lib/hosts/route");
    const { currentScope } = await import("@/lib/hosts/scope-context");
    const handler = withHostScope(async (request: Request) =>
      request ? currentScope() : null,
    );
    const req = new Request("https://sur.tienda.example/api/store/cart", {
      headers: { host: "sur.tienda.example" },
    });
    expect(await handler(req)).toBe("sur");
    expect(currentScope()).toBeNull();
  });
});

describe("host cerrado: nunca indexable (P12)", () => {
  it("toda página y ruta del BFF lleva noindex y no-referrer, sin HWE_NOINDEX", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    for (const url of [
      "https://sur.tienda.example/",
      "https://sur.tienda.example/access",
      "https://sur.tienda.example/products/vela",
      "https://sur.tienda.example/api/store/cart",
      "https://sur.tienda.example/api/auth/me",
    ]) {
      const res = await send(url);
      expect(res.status, url).not.toBe(404);
      expect(res.headers.get("x-robots-tag"), url).toBe("noindex, nofollow");
      expect(res.headers.get("referrer-policy"), url).toBe("no-referrer");
    }
  });

  it("la página de acceso del cerrado responde (no 404) con noindex", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const res = await send("https://sur.tienda.example/access");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toBe(
      "https://sur.tienda.example/hwe-scope/es/sur/access",
    );
  });

  it("una tienda normal y el principal no llevan esas cabeceras", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    for (const url of ["https://norte.tienda.example/", "https://tienda.example/"]) {
      const res = await send(url);
      expect(res.headers.get("x-robots-tag"), url).toBeNull();
      expect(res.headers.get("referrer-policy"), url).toBeNull();
    }
  });
});

describe("llamadas internas de WordPress con el secreto interno", () => {
  it("pasan aunque el Host sea el interno (frontend:3000); sin secreto, 404", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    vi.stubEnv("HWE_REVALIDATION_SECRET", "secreto-interno-de-prueba-0123456789");
    const ok = await send("http://frontend:3000/api/consent-stats", {
      headers: { "x-hwe-internal-secret": "secreto-interno-de-prueba-0123456789" },
    });
    expect(ok.status).not.toBe(404);
    const wrong = await send("http://frontend:3000/api/consent-stats", {
      headers: { "x-hwe-internal-secret": "otro" },
    });
    expect(wrong.status).toBe(404);
    expect((await send("http://frontend:3000/api/consent-stats")).status).toBe(404);
  });
});

describe("arte de marca del host cerrado (P2, frontend)", () => {
  it.each([
    "/favicon.ico",
    "/manifest.webmanifest",
    "/icon",
    "/icon/1",
    "/apple-icon",
    "/apple-icon/1",
  ])(
    "%s → 404 en el host cerrado y sin tocar en una tienda o el principal",
    async (path) => {
      vi.stubEnv("HWE_HOSTS", MAP);
      expect((await send(`https://sur.tienda.example${path}`)).status).toBe(404);
      for (const host of ["norte.tienda.example", "tienda.example"]) {
        const res = await send(`https://${host}${path}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("x-middleware-rewrite")).toBeNull();
      }
    },
  );
});
