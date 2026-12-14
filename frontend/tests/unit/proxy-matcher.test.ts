import { describe, expect, it, vi } from "vitest";
import { config } from "@/proxy";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  El `matcher` del proxy (Next lo exige como literal en `config.matcher`).
//
//  next-intl reescribe las páginas sin prefijo de idioma; si además recibe
//  `/icon` o `/apple-icon` (las rutas de metadatos dinámicas de Next), no las
//  trata como archivos y responde con una página 404 en vez de la imagen. Se
//  excluyen esas dos rutas EXACTAS, sin tocar `/icon-guide` ni `/api/*`.
// ============================================================================

/**
 * Semántica de Next para un matcher en forma de grupo (`/((?!…).*)`): el
 * fuente se ancla con `^…$` y se prueba contra el pathname completo. Los
 * sufijos de transporte (`.rsc`, `.json`…) no cambian qué páginas entran.
 */
/**
 * El patrón de las PÁGINAS (el primero). Los demás son rutas exactas del arte de marca, que
 * entran solo para las tiendas por host y salen antes de next-intl (ver el último test).
 */
function matches(pathname: string): boolean {
  return new RegExp(`^${config.matcher[0]}$`).test(pathname);
}

describe("matcher del proxy", () => {
  it("el patrón de páginas no entra en las rutas de metadatos dinámicas de Next", () => {
    expect(matches("/icon")).toBe(false);
    expect(matches("/apple-icon")).toBe(false);
    // `generateImageMetadata` sirve las variantes en `/icon/<id>`.
    expect(matches("/icon/1")).toBe(false);
    expect(matches("/apple-icon/1")).toBe(false);
  });

  it("el arte de marca que entra no pasa por next-intl (sin reescritura ni redirección)", async () => {
    const { proxy } = await import("@/proxy");
    const { NextRequest } = await import("next/server");
    for (const path of [
      "/icon",
      "/icon/1",
      "/apple-icon",
      "/favicon.ico",
      "/manifest.webmanifest",
    ]) {
      const res = await proxy(new NextRequest(new URL(path, "https://tienda.example")));
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-middleware-rewrite"), path).toBeNull();
      expect(res.headers.get("location"), path).toBeNull();
    }
  });

  it("no entra en el túnel de Sentry (sin i18n, sesión ni CSRF)", () => {
    expect(matches("/monitoring")).toBe(false);
    expect(matches("/monitoring/")).toBe(false);
    // Una página que solo empieza igual sigue pasando por el proxy.
    expect(matches("/monitoring-guide")).toBe(true);
    expect(matches("/en/monitoring")).toBe(true);
  });

  it("sí entra en las páginas (con y sin prefijo de idioma)", () => {
    expect(matches("/")).toBe(true);
    expect(matches("/products")).toBe(true);
    expect(matches("/en/products")).toBe(true);
  });

  it("sí entra en la API: la barrera de Origin sigue aplicándose", () => {
    expect(matches("/api/csrf")).toBe(true);
  });

  it("no excluye rutas que solo empiezan como un icono", () => {
    expect(matches("/icon-guide")).toBe(true);
    expect(matches("/apple-icon-guide")).toBe(true);
    expect(matches("/en/icon-guide")).toBe(true);
  });
});
