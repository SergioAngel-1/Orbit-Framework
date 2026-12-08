import { afterEach, describe, expect, it, vi } from "vitest";

// Las URL internas de estos tests no dependen del registro de la instancia: sin
// este mock, una tienda que remapee `/reset-password` o `/verify-email` con
// `publicPaths` haría fallar la suite del núcleo. Los mapas se prueban en
// `email-links.public-paths.test.ts`.
vi.mock("@/instance/registry", () => ({ instanceRegistry: {} }));

import { authEmailLocale, authEmailUrl } from "./email-links";

afterEach(() => {
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

describe("authEmailLocale", () => {
  it("acepta un idioma del sitio y cae al por defecto con cualquier otra cosa", () => {
    expect(authEmailLocale("en")).toBe("en");
    expect(authEmailLocale("es")).toBe("es");
    expect(authEmailLocale("xx")).toBe("es");
    expect(authEmailLocale(undefined)).toBe("es");
    expect(authEmailLocale({ toString: () => "en" })).toBe("es");
  });
});

describe("authEmailUrl", () => {
  it("lleva el prefijo del idioma salvo en el por defecto", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://tienda.example/";
    expect(authEmailUrl("/reset-password", "es")).toBe(
      "https://tienda.example/reset-password",
    );
    expect(authEmailUrl("/verify-email", "en")).toBe(
      "https://tienda.example/en/verify-email",
    );
  });
});

describe("enlaces de correo con tiendas por host", () => {
  const MAP = JSON.stringify({
    main: ["tienda.example"],
    scopes: { norte: { hosts: ["norte.tienda.example"], class: "store" } },
  });

  it("con el mapa, el enlace lleva el origen de la tienda de la petición", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    vi.stubEnv("ALLOWED_ORIGIN", "https://tienda.example");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tienda.example");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    expect(runWithScope("norte", () => authEmailUrl("/reset-password", "es"))).toBe(
      "https://norte.tienda.example/reset-password",
    );
    expect(runWithScope(null, () => authEmailUrl("/reset-password", "es"))).toBe(
      "https://tienda.example/reset-password",
    );
    vi.unstubAllEnvs();
  });

  it("sin el mapa, el de siempre aunque haya ámbito", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tienda.example");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    expect(runWithScope("norte", () => authEmailUrl("/reset-password", "es"))).toBe(
      "https://tienda.example/reset-password",
    );
    vi.unstubAllEnvs();
  });
});
