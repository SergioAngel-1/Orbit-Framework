import { afterEach, describe, expect, it, vi } from "vitest";
import { instanceRegistry } from "@/instance/registry";
import { storePageAllowed } from "@/lib/hosts/routes";

// ============================================================================
//  Tiendas por host en el ejemplo vivo (contrato 2.8): el registro declara la lista
//  blanca de la clase cerrada y el árbol `hwe-scope/[scope]` trae una portada. El job
//  «contrato» superpone el ejemplo, construye esa vista y corre la suite del núcleo.
// ============================================================================

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("tiendas por host del ejemplo (contrato 2.8)", () => {
  it("la clase cerrada sirve solo sus páginas", () => {
    expect(instanceRegistry.hosts?.closed?.pages).toContain("/access");
    expect(storePageAllowed("closed", "/access")).toBe(true);
    expect(storePageAllowed("closed", "/account")).toBe(false);
  });

  it("la portada de la tienda da 404 a un ámbito fuera del mapa y noindex a uno cerrado", async () => {
    vi.stubEnv(
      "HWE_HOSTS",
      JSON.stringify({
        main: ["tienda.example"],
        scopes: { sur: { hosts: ["sur.tienda.example"], class: "closed" } },
      }),
    );
    const page = await import("@/app/[locale]/hwe-scope/[scope]/page");
    const meta = await page.generateMetadata({
      params: Promise.resolve({ locale: "es", scope: "sur" }),
    });
    expect(meta.robots).toMatchObject({ index: false, follow: false });
    await expect(
      page.default({ params: Promise.resolve({ locale: "es", scope: "nada" }) }),
    ).rejects.toThrow();
  });
});

describe("página de acceso del ejemplo (contrato 2.8)", () => {
  it("es dinámica y noindex en un host cerrado", async () => {
    vi.stubEnv(
      "HWE_HOSTS",
      JSON.stringify({
        main: ["tienda.example"],
        scopes: { sur: { hosts: ["sur.tienda.example"], class: "closed", access: true } },
      }),
    );
    const page = await import("@/app/[locale]/hwe-scope/[scope]/access/page");
    expect(page.dynamic).toBe("force-dynamic");
    const meta = await page.generateMetadata({
      params: Promise.resolve({ locale: "es", scope: "sur" }),
    });
    expect(meta.robots).toMatchObject({ index: false, follow: false });
  });
});
