import { describe, expect, it, vi } from "vitest";

vi.mock("@/instance/registry", () => ({ instanceRegistry: {} }));

import {
  buildGoneHtml,
  compileRedirects,
  isLegacyPlatformPath,
  matchRedirect,
} from "./redirects";
import type { InstanceRedirect } from "./types";

const rules = compileRedirects([
  { from: "/tienda/vela-roja/", to: "/products/vela-roja" },
  { from: "/producto/*", to: "/products/*" },
  { from: "/producto/especial/*", to: "/learn" },
  { from: "/oferta", to: "/products?category=ofertas" },
  { from: "/temporal", to: "/blog", permanent: false },
  { from: "/fuera", to: "https://otra.example/x" },
]);

describe("matchRedirect", () => {
  it("exacta, con o sin barra final, conserva la consulta", () => {
    expect(matchRedirect("/tienda/vela-roja", "?utm_source=x", rules)).toEqual({
      location: "/products/vela-roja?utm_source=x",
      status: 301,
    });
    expect(matchRedirect("/tienda/vela-roja/", "", rules)?.location).toBe(
      "/products/vela-roja",
    );
  });

  it("prefijo: copia el resto en el `*`; el más largo manda", () => {
    expect(matchRedirect("/producto/camiseta/", "", rules)?.location).toBe(
      "/products/camiseta",
    );
    expect(matchRedirect("/producto/especial/algo", "", rules)?.location).toBe(
      "/learn",
    );
    expect(matchRedirect("/producto", "", rules)?.location).toBe("/products");
    // Un texto que solo EMPIEZA igual no es el prefijo.
    expect(matchRedirect("/productos/x", "", rules)).toBeNull();
  });

  it("un destino con consulta propia no hereda la de la petición", () => {
    expect(matchRedirect("/oferta", "?a=1", rules)?.location).toBe(
      "/products?category=ofertas",
    );
  });

  it("302 si no es permanente; destino absoluto tal cual", () => {
    expect(matchRedirect("/temporal", "", rules)?.status).toBe(302);
    expect(matchRedirect("/fuera", "", rules)?.location).toBe("https://otra.example/x");
  });

  it("una ruta codificada se compara decodificada", () => {
    const encoded = compileRedirects([
      { from: "/categoría/velas", to: "/categories/velas" },
    ]);
    expect(matchRedirect("/categor%C3%ADa/velas", "", encoded)?.location).toBe(
      "/categories/velas",
    );
  });

  it("sin reglas, nada", () => {
    expect(matchRedirect("/x", "", compileRedirects(undefined))).toBeNull();
  });
});

describe("compileRedirects", () => {
  it.each([
    [{ from: "sin-barra", to: "/a" }],
    [{ from: "//evil.example", to: "/a" }],
    [{ from: "/a?x=1", to: "/b" }],
    [{ from: "/*", to: "/b" }],
    [{ from: "/api/x", to: "/b" }],
    [{ from: "/a", to: "javascript:alert(1)" }],
    [{ from: "/a", to: "//evil.example" }],
    [{ from: "/a/", to: "/a" }],
    [{ from: "/a/*", to: "/a/b/*" }],
    [{ from: "/a", gone: true, to: "/b" }],
    [{ from: "/a", gone: true, permanent: true }],
    [{ from: "/a", gone: "sí" }],
    [{ from: "/a", gone: false }],
    [{ from: "/api/x", gone: true }],
  ])("descarta una regla inválida (%j) y en modo estricto lanza", (entry) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const compiled = compileRedirects([entry as unknown as InstanceRedirect]);
    expect(compiled.exact.size + compiled.prefixes.length).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(() =>
      compileRedirects([entry as unknown as InstanceRedirect], { strict: true }),
    ).toThrow(/redirects:/);
  });

  it("un `from` repetido: manda la primera", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const compiled = compileRedirects([
      { from: "/a", to: "/b" },
      { from: "/a/", to: "/c" },
    ]);
    expect(matchRedirect("/a", "", compiled)?.location).toBe("/b");
    warn.mockRestore();
  });
});

describe("rutas retiradas (`gone`)", () => {
  const rules = compileRedirects([
    { from: "/catalogo-viejo/*", gone: true },
    { from: "/catalogo-viejo/vigente", to: "/products" },
    { from: "/wp-login.php", gone: true },
  ]);

  it("una regla `gone` responde 410 sin destino, exacta o por prefijo", () => {
    expect(matchRedirect("/wp-login.php", "", rules)).toEqual({
      location: null,
      status: 410,
    });
    expect(matchRedirect("/catalogo-viejo/x/", "?a=1", rules)).toEqual({
      location: null,
      status: 410,
    });
  });

  it("una exacta manda sobre un prefijo `gone`", () => {
    expect(matchRedirect("/catalogo-viejo/vigente", "", rules)).toEqual({
      location: "/products",
      status: 301,
    });
  });

  it("compila en modo estricto", () => {
    expect(() =>
      compileRedirects([{ from: "/x/*", gone: true }], { strict: true }),
    ).not.toThrow();
  });
});

describe("buildGoneHtml", () => {
  it("por defecto: página neutra en español, noindex, enlace a la home y sin hojas externas", () => {
    const html = buildGoneHtml(undefined);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain('<html lang="es">');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<a href="/">');
    expect(html).not.toMatch(/<link|<script/);
  });

  it("personalizable con datos, escapados; colores y enlaces inválidos se ignoran", () => {
    const html = buildGoneHtml({
      lang: "en",
      title: "Gone <b>away</b>",
      message: "Nos mudamos & mejoramos",
      links: [
        { label: "Tienda", href: "/products" },
        { label: "Fuera", href: "https://otra.example/x" },
        { label: "Malo", href: "javascript:alert(1)" },
        { label: "Protocolo", href: "//evil.example" },
      ],
      colors: { background: "#000", foreground: "red;}body{x:y", link: "rgb(1, 2, 3)" },
    });
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>Gone &lt;b&gt;away&lt;/b&gt;</title>");
    expect(html).toContain("Nos mudamos &amp; mejoramos");
    expect(html).toContain('<a href="/products">Tienda</a>');
    expect(html).toContain('<a href="https://otra.example/x">Fuera</a>');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("evil.example");
    expect(html).toContain("background:#000");
    expect(html).not.toContain("body{x:y");
    expect(html).toContain("a{color:rgb(1, 2, 3)}");
  });
});

describe("isLegacyPlatformPath", () => {
  it.each([
    "/wp-login.php",
    "/xmlrpc.php",
    "/wp-sitemap.xml",
    "/wp-sitemap-posts-post-1.xml",
    "/sitemap_index.xml",
    "/product-sitemap.xml",
    "/wp-admin/admin-ajax.php",
    "/wp-content/uploads/2020/01/a.jpg",
    "/wp-includes/js/jquery.js",
    "/wp-json/wp/v2/posts",
  ])("%s es de WordPress", (path) => {
    expect(isLegacyPlatformPath(path)).toBe(true);
  });

  it.each([
    "/sitemap.xml",
    "/sitemap/catalogo.xml",
    "/robots.txt",
    "/a/b-sitemap.xml",
    "/favicon.ico",
  ])("%s no", (path) => {
    expect(isLegacyPlatformPath(path)).toBe(false);
  });
});
