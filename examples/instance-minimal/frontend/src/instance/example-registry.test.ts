import { describe, expect, it, vi } from "vitest";
import { instanceRegistry } from "@/instance/registry";
import { resolveTimeZone } from "@/i18n/request";
import { catalogFor } from "@/i18n/messages/catalogs";
import { pickClientMessages } from "@/lib/i18n/client-messages";
import { toInternalPath, toPublicPath } from "@/lib/instance/public-paths";
import {
  isSitemapPathExcluded,
  resolveInstanceSitemap,
} from "@/lib/instance/sitemap";
import { resolveDynamicSitemapEntries } from "@/lib/instance/sitemap-dynamic";
import { instanceServerRegistry } from "@/instance/registry.server";

// El proveedor del ejemplo lee la config del sitio (WordPress, `server-only`); aquí no hay CMS.
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  getSiteConfig: async () => ({}),
}));

// ============================================================================
//  Campos del registro del ejemplo que llegan con el contrato 2.2: una ruta pública de bajo
//  impacto y la zona horaria de la tienda. El job «contrato» superpone este registro al del
//  framework y corre la suite del núcleo: estos datos no pueden alterar sus tests.
// ============================================================================

describe("registro del ejemplo (contrato 2.2)", () => {
  it("sirve `/about` en `/nosotros` y deshace el camino", () => {
    expect(instanceRegistry.publicPaths).toMatchObject({
      "/about": "/nosotros",
    });
    expect(toPublicPath("/about", "es")).toBe("/nosotros");
    expect(toInternalPath("/nosotros", "es")).toBe("/about");
  });

  it("remapea también una vista de auth, para que el contrato cace tests no aislados", () => {
    expect(instanceRegistry.publicPaths).toMatchObject({
      "/reset-password": "/example-access",
    });
    expect(toPublicPath("/reset-password", "es")).toBe("/example-access");
    expect(toInternalPath("/example-access", "es")).toBe("/reset-password");
  });

  it("declara una página propia y una exclusión del sitemap (contrato 2.3)", () => {
    const rules = resolveInstanceSitemap(instanceRegistry.sitemap);
    expect(rules.pages).toEqual([
      { path: "/example", changeFrequency: "yearly", priority: 0.3 },
    ]);
    expect(isSitemapPathExcluded("/legal/cookies", rules)).toBe(true);
    expect(isSitemapPathExcluded("/legal/privacy", rules)).toBe(false);
  });

  it("da el origen del carrito desde su cookie, y sin ella ninguno (contrato 2.11)", async () => {
    const source = (cookie?: string) =>
      instanceServerRegistry.cartSource?.(new Headers(cookie ? { cookie } : {}));

    expect(await source("a=1; example_source=utm%7Cboletin; b=2")).toEqual({
      type: "utm",
      source: "boletin",
    });
    expect(await source("a=1")).toBeNull();
    expect(await source()).toBeNull();
  });

  it("declara un proveedor dinámico del sitemap en el registro de servidor y el núcleo lo resuelve (contrato 2.10)", async () => {
    expect(instanceRegistry.sitemap).not.toHaveProperty("dynamic");
    const entries = await resolveDynamicSitemapEntries(
      "paginas",
      instanceServerRegistry.sitemap?.dynamic,
      (load) => load,
    );
    expect(entries).toEqual([
      { path: "/example-dynamic", changeFrequency: "weekly", priority: 0.4 },
    ]);
  });

  it("declara la zona horaria de la tienda", () => {
    expect(instanceRegistry.timeZone).toBe("America/Bogota");
    expect(resolveTimeZone("es")).toBe("America/Bogota");
    // Un idioma sin entrada del mapa cae al valor de la instancia, no al de la plantilla.
    expect(resolveTimeZone("en")).toBe("America/Bogota");
  });
});

describe("registro del ejemplo: namespaces de cliente propios", () => {
  it("manda al navegador el namespace que lee su Client Component", () => {
    expect(instanceRegistry.clientNamespaces).toEqual(["about"]);
    const picked = pickClientMessages(catalogFor("es"));
    expect(picked).toHaveProperty("about");
    // Los del núcleo siguen viajando.
    expect(picked).toHaveProperty("login");
  });
});
