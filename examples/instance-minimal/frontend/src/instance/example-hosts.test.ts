import { afterEach, describe, expect, it, vi } from "vitest";
import { instanceRegistry } from "@/instance/registry";
import { storePageAllowed } from "@/lib/hosts/routes";

// ============================================================================
//  Tiendas por host en el ejemplo vivo (contrato 2.8): el registro declara la lista
//  blanca de la clase cerrada y el árbol `hwe-scope/[locale]/[scope]` trae una portada. El job
//  «contrato» superpone el ejemplo, construye esa vista y corre la suite del núcleo.
// ============================================================================

// Los componentes de servidor del ejemplo fijan el idioma; fuera de Next no hay petición.
vi.mock("next-intl/server", () => ({ setRequestLocale: () => {} }));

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
    const page = await import("@/app/hwe-scope/[locale]/[scope]/page");
    const meta = await page.generateMetadata({
      params: Promise.resolve({ locale: "es", scope: "sur" }),
    });
    expect(meta.robots).toMatchObject({ index: false, follow: false });
    // `notFound()` lanza el error de Next con el digest del 404.
    await expect(
      page.default({ params: Promise.resolve({ locale: "es", scope: "nada" }) }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("404") });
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
    const page = await import("@/app/hwe-scope/[locale]/[scope]/access/page");
    expect(page.dynamic).toBe("force-dynamic");
    const meta = await page.generateMetadata({
      params: Promise.resolve({ locale: "es", scope: "sur" }),
    });
    expect(meta.robots).toMatchObject({ index: false, follow: false });
  });
});

describe("una página del host cerrado no lleva nada del sitio principal (contrato 2.8)", () => {
  it("ni su URL, ni su marca, ni JSON-LD, ni medición", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://principal.example");
    vi.stubEnv(
      "HWE_HOSTS",
      JSON.stringify({
        main: ["principal.example"],
        scopes: { sur: { hosts: ["sur.principal.example"], class: "closed" } },
      }),
    );
    const { renderToStaticMarkup } = await import("react-dom/server");
    const layout = await import("@/app/hwe-scope/[locale]/[scope]/layout");
    const page = await import("@/app/hwe-scope/[locale]/[scope]/page");
    const params = Promise.resolve({ locale: "es", scope: "sur" });
    const html = renderToStaticMarkup(
      await layout.default({ children: await page.default({ params }), params }),
    );
    expect(html).toContain('data-store-class="closed"');
    expect(html).not.toMatch(/principal\.example/);
    expect(html).not.toMatch(/application\/ld\+json/);
    expect(html).not.toMatch(/googletagmanager|gtag\(|fbq\(|connect\.facebook|analytics\.tiktok/);
    const meta = await layout.generateMetadata({ params });
    expect(meta.robots).toMatchObject({ index: false, follow: false });
    expect(meta.openGraph).toBeNull();
  });
});
