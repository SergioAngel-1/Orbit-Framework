import { describe, expect, it, vi } from "vitest";
import { compileRedirects } from "@/lib/instance/redirects";

// ============================================================================
//  El proxy REAL con las redirecciones de la instancia: la URL antigua responde
//  301 antes de que next-intl la trate como una página (y la pinte en 404).
// ============================================================================

// Registro del framework más estas reglas: ni `publicPaths` ni otros datos de la instancia
// cambian lo que responde el proxy. El registro real solo se valida en el contrato del final.
vi.mock("@/instance/registry", () => {
  return {
    instanceRegistry: {
      revalidationTags: [],
      redirects: [
        { from: "/producto/*", to: "/products/*" },
        { from: "/quienes-somos", to: "/about" },
        { from: "/temporal", to: "/blog", permanent: false },
        { from: "/catalogo-viejo/*", gone: true },
        { from: "/wp-login.php", gone: true },
        { from: "/product-sitemap.xml", to: "/sitemap.xml" },
      ],
      goneResponse: { title: "Retirada", links: [{ label: "Inicio", href: "/" }] },
    },
  };
});

const ORIGIN = "https://tienda.example";

async function get(path: string) {
  const { proxy } = await import("@/proxy");
  const { NextRequest } = await import("next/server");
  return proxy(new NextRequest(new URL(path, ORIGIN)));
}

describe("proxy con redirecciones de la instancia", () => {
  it("la URL antigua responde 301 a la nueva, con su consulta", async () => {
    const res = await get("/producto/vela-roja/?utm_source=old");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(
      `${ORIGIN}/products/vela-roja?utm_source=old`,
    );
  });

  it("una ruta sin regla sigue su camino", async () => {
    const res = await get("/about");
    expect(res.status).not.toBe(301);
  });

  it("302 si la regla no es permanente; prefijo con `/*`", async () => {
    expect((await get("/temporal")).status).toBe(302);
    const res = await get("/producto/a/b");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/products/a/b`);
  });

  it("una regla `gone` responde 410 con noindex, HTML mínimo y caché de una hora", async () => {
    const res = await get("/catalogo-viejo/vela");
    expect(res.status).toBe(410);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(res.headers.get("location")).toBeNull();
    const body = await res.text();
    expect(body).toContain("<title>Retirada</title>");
    expect(body).toContain('<a href="/">Inicio</a>');
  });

  it("rutas con extensión de WordPress: actúan solo si hay regla", async () => {
    expect((await get("/wp-login.php")).status).toBe(410);
    const sitemap = await get("/product-sitemap.xml");
    expect(sitemap.status).toBe(301);
    expect(sitemap.headers.get("location")).toBe(`${ORIGIN}/sitemap.xml`);
    // Sin regla: pasa como si el proxy no hubiera entrado (ni idioma ni sesión).
    const asset = await get("/wp-content/uploads/2020/01/a.jpg");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("x-middleware-next")).toBe("1");
    expect(asset.headers.get("x-middleware-rewrite")).toBeNull();
  });
});

describe("barra final en un solo salto (`skipTrailingSlashRedirect`)", () => {
  it("una URL de legado con barra va directa a su destino (sin 308 intermedio)", async () => {
    const res = await get("/quienes-somos/?a=1");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/about?a=1`);
    expect((await get("/catalogo-viejo/x/")).status).toBe(410);
  });

  it("una ruta sin regla recibe el mismo 308 de siempre a la forma sin barra", async () => {
    for (const [path, target] of [
      ["/about/?a=1", "/about?a=1"],
      ["/en/", "/en"],
      ["/api/csrf/", "/api/csrf"],
      ["/foo.png/", "/foo.png"],
      ["/products//", "/products"],
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(308);
      expect(res.headers.get("location"), path).toBe(`${ORIGIN}${target}`);
    }
  });

  it("la raíz no se toca", async () => {
    expect((await get("/")).status).not.toBe(308);
  });
});

describe("matcher del proxy", () => {
  it("las rutas con extensión de WordPress y las de barra final entran; el resto con punto no", async () => {
    const { config } = await import("@/proxy");
    // Módulo interno de Next: es el que compila el `matcher` al construir.
    const { getMiddlewareMatchers } =
      (await import("next/dist/build/analysis/get-page-static-info.js")) as unknown as {
        getMiddlewareMatchers: (m: unknown, c: object) => { regexp: string }[];
      };
    const { isLegacyPlatformPath } = await import("@/lib/instance/redirects");
    const matchers = getMiddlewareMatchers(config.matcher, {}).map(
      (m) => new RegExp(m.regexp),
    );
    const enters = (path: string) => matchers.some((re) => re.test(path));
    for (const path of [
      "/wp-login.php",
      "/xmlrpc.php",
      "/wp-sitemap.xml",
      "/sitemap_index.xml",
      "/product-sitemap.xml",
      "/wp-admin/admin-ajax.php",
      "/wp-content/uploads/a.jpg",
      "/wp-includes/js/x.js",
      "/wp-json/wp/v2/posts",
    ]) {
      expect(enters(path), path).toBe(true);
      expect(isLegacyPlatformPath(path), path).toBe(true);
    }
    for (const path of ["/about/", "/foo.png/", "/icon/"]) {
      expect(enters(path), path).toBe(true);
    }
    for (const path of [
      "/sitemap.xml",
      "/robots.txt",
      "/_next/static/a.js",
      "/a/b.png",
    ]) {
      expect(enters(path), path).toBe(false);
    }
  });
});

describe("guarda de staging (HWE_NOINDEX)", () => {
  it("las páginas llevan X-Robots-Tag solo con la guarda activa", async () => {
    expect((await get("/about")).headers.get("x-robots-tag")).toBeNull();
    vi.stubEnv("HWE_NOINDEX", "true");
    try {
      expect((await get("/about")).headers.get("x-robots-tag")).toBe(
        "noindex, nofollow",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("contrato: las redirecciones del registro real son válidas", () => {
  it("compilan en modo estricto", async () => {
    const { instanceRegistry } =
      await vi.importActual<typeof import("@/instance/registry")>(
        "@/instance/registry",
      );
    expect(() =>
      compileRedirects(instanceRegistry.redirects, { strict: true }),
    ).not.toThrow();
  });
});
