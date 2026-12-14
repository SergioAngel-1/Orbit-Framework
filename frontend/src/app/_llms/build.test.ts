import { beforeEach, describe, expect, it, vi } from "vitest";
import { STARTER_COPY, itStarterCopy } from "../../../tests/helpers/starter-copy";
import { CONFIG_DEFAULTS } from "@/lib/config/defaults";
import type { SiteConfig } from "@/lib/config/types";
import es from "@/i18n/messages/es.json";
import { catalogFor, hasOwnCatalog } from "@/i18n/messages/catalogs";

// Las URL que construye el núcleo no dependen del registro de la instancia: estos tests
// fijan el caso sin mapa público (los mapas se prueban en los `*.public-paths.test.ts`).
// El registro es mutable para probar `sitemap.exclude` sin tocar el del framework.
const registry = vi.hoisted(() => ({ sitemap: undefined as unknown }));
vi.mock("@/instance/registry", () => ({ instanceRegistry: registry }));

let currentConfig: SiteConfig;
let degraded = false;

vi.mock("@/lib/config", () => ({
  getSiteConfig: async () => currentConfig,
  isFallbackSiteConfig: () => degraded,
}));
vi.mock("@/lib/catalog/products", () => ({
  getCategories: async () => [
    { slug: "camisetas", name: "Camisetas", description: "<p>Algodón.</p>" },
    { slug: "gorras", name: "Gorras", description: null },
  ],
}));
// `t` mínimo sobre los catálogos reales (sin ICU: solo {brand} y {name}).
vi.mock("next-intl/server", () => ({
  getTranslations: async ({
    locale,
    namespace,
  }: {
    locale: string;
    namespace: string;
  }) => {
    const root = (locale === "en" ? catalogFor("en") : es) as unknown as Record<
      string,
      unknown
    >;
    const ns = root[namespace] as Record<string, unknown>;
    return (key: string, values: Record<string, string> = {}) => {
      const value = key
        .split(".")
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], ns);
      return String(value).replace(
        /\{(\w+)\}/g,
        (_, name: string) => values[name] ?? "",
      );
    };
  },
}));

import { absolutizeLinks, buildLlmsTxt } from "./build";

beforeEach(() => {
  degraded = false;
  registry.sitemap = undefined;
  currentConfig = structuredClone(CONFIG_DEFAULTS);
  currentConfig.brand.name = "Mi Tienda";
  currentConfig.brand.url = "https://mitienda.example/";
  currentConfig.geo.llms_txt_enabled = true;
});

describe("absolutizeLinks", () => {
  it("vuelve absolutos los enlaces de ruta raíz y deja en paz el resto", () => {
    const base = "https://mitienda.example";
    expect(
      absolutizeLinks(
        [
          "- [Garantía](/garantia): Qué cubre.",
          "- [Inicio](/): Portada.",
          "- [Ya absoluto](https://otro.example/x)",
          "- [Protocolo relativo](//cdn.example/x)",
          "- [Ancla](#seccion)",
        ].join("\n"),
        base,
      ),
    ).toBe(
      [
        "- [Garantía](https://mitienda.example/garantia): Qué cubre.",
        "- [Inicio](https://mitienda.example): Portada.",
        "- [Ya absoluto](https://otro.example/x)",
        "- [Protocolo relativo](//cdn.example/x)",
        "- [Ancla](#seccion)",
      ].join("\n"),
    );
  });

  it("buildLlmsTxt no deja ningún enlace relativo aunque el copy de la instancia lo traiga", async () => {
    currentConfig.brand.description =
      "Lee la [garantía](/garantia) y el [índice](/productos/a-z).";
    const body = (await buildLlmsTxt("es"))!;
    expect(body).toContain("[garantía](https://mitienda.example/garantia)");
    expect(body).toContain("[índice](https://mitienda.example/productos/a-z)");
    expect(body).not.toMatch(/\]\(\/(?!\/)/);
  });
});

describe("buildLlmsTxt", () => {
  itStarterCopy(
    "lista páginas y categorías con URLs absolutas del idioma",
    async () => {
      const body = (await buildLlmsTxt("es"))!;
      expect(body).toContain("# Mi Tienda");
      expect(body).toContain(
        "- [Inicio](https://mitienda.example): Página principal de Mi Tienda.",
      );
      expect(body).toContain("(https://mitienda.example/products)");
      expect(body).toContain(
        "- [Camisetas](https://mitienda.example/categories/camisetas): Algodón.",
      );
      expect(body).toContain("Productos de la categoría Gorras.");
      expect(body).toContain("https://mitienda.example/sitemap.xml");
    },
  );

  // Sin catálogo propio para `en` (instancia monolingüe) no hay copy inglés que comprobar.
  it.skipIf(!hasOwnCatalog("en") || !STARTER_COPY)(
    "en inglés usa el copy y las URLs del idioma",
    async () => {
      const body = (await buildLlmsTxt("en"))!;
      expect(body).toContain("## Main pages");
      expect(body).toContain(
        "- [Home](https://mitienda.example/en): Mi Tienda home page.",
      );
      expect(body).toContain("(https://mitienda.example/en/legal/privacy)");
    },
  );

  it.skipIf(!hasOwnCatalog("en"))(
    "la descripción de marca sale en el idioma",
    async () => {
      currentConfig.brand.description = "Descripción";
      (currentConfig.brand as Record<string, unknown>).description_en = "Description";
      expect(await buildLlmsTxt("es")).toContain("\nDescripción\n");
      expect(await buildLlmsTxt("en")).toContain("\nDescription\n");
    },
  );

  it("sin datos legales en el panel no publica correo ni razón social ajenos", async () => {
    const body = (await buildLlmsTxt("es"))!;
    expect(body).not.toContain("@");
    expect(body).not.toContain("Razón social");
  });

  itStarterCopy(
    "datos clave solo con lo que el panel trae; el cargo del responsable no va",
    async () => {
      currentConfig.legal.company = "Mi Tienda SL";
      currentConfig.seo.founder_name = "Ana Ruiz";
      currentConfig.seo.founder_role = "Fundadora";
      const body = (await buildLlmsTxt("es"))!;
      expect(body).toContain("- Razón social: Mi Tienda SL");
      expect(body).toContain("- Responsable: Ana Ruiz");
      expect(body).not.toContain("Fundadora");
    },
  );

  describe("exclusiones del registro de la instancia", () => {
    it("una exclusión exacta retira el documento legal", async () => {
      registry.sitemap = { exclude: ["/legal/privacy"] };
      const body = (await buildLlmsTxt("es"))!;

      expect(body).not.toContain("/legal/privacy");
      expect(body).toContain("/legal/cookies");
    });

    it("una exclusión con `/*` retira todos los legales", async () => {
      registry.sitemap = { exclude: ["/legal/*"] };
      const body = (await buildLlmsTxt("es"))!;

      expect(body).not.toContain("/legal/privacy");
      expect(body).not.toContain("/legal/terms");
    });

    it("una sección que queda vacía no se emite (ni su encabezado)", async () => {
      registry.sitemap = { exclude: ["/legal/*"] };
      const withoutLegal = (await buildLlmsTxt("es"))!;
      registry.sitemap = undefined;
      const full = (await buildLlmsTxt("es"))!;

      // El encabezado de la sección legal es la única línea `## …` que desaparece.
      const headings = (body: string) =>
        body.split("\n").filter((l) => l.startsWith("## "));
      expect(headings(full).length - headings(withoutLegal).length).toBe(1);
      expect(withoutLegal).not.toMatch(/## [^\n]*\n\n## /);
    });

    it("también retira una página principal y no toca el resto", async () => {
      registry.sitemap = { exclude: ["/about"] };
      const body = (await buildLlmsTxt("es"))!;

      expect(body).not.toContain("https://mitienda.example/about");
      expect(body).toContain("https://mitienda.example/products");
    });

    it("retira una guía por su ruta interna", async () => {
      currentConfig.modules = { ...currentConfig.modules, landings: true };
      currentConfig.landings = {
        registry: "guide | Guide | article",
        editorial: {
          guide: {
            published: true,
            url: { base: "area", path: "guide" },
          },
        },
      };
      expect(await buildLlmsTxt("es")).toContain("/learn/guide");

      registry.sitemap = { exclude: ["/learn/guide"] };
      expect(await buildLlmsTxt("es")).not.toContain("/learn/guide");
    });

    it("retira una categoría por su ruta interna (exacta o con `/*`) y no toca las demás", async () => {
      registry.sitemap = { exclude: ["/categories/camisetas"] };
      let body = (await buildLlmsTxt("es"))!;
      expect(body).not.toContain("/categories/camisetas");
      expect(body).toContain("/categories/gorras");

      registry.sitemap = { exclude: ["/categories/*"] };
      body = (await buildLlmsTxt("es"))!;
      expect(body).not.toContain("/categories/");
    });

    it("sin el campo, la salida es idéntica a la de listas vacías", async () => {
      const baseline = await buildLlmsTxt("es");
      registry.sitemap = { pages: [], exclude: [] };
      expect(await buildLlmsTxt("es")).toBe(baseline);
    });
  });

  it("desactivado en el panel: no hay fichero", async () => {
    currentConfig.geo.llms_txt_enabled = false;
    expect(await buildLlmsTxt("es")).toBeNull();
  });

  it("con la config degradada no publica URLs con el dominio por defecto", async () => {
    degraded = true;
    expect(await buildLlmsTxt("es")).toBeNull();
  });
});
