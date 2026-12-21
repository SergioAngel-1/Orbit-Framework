import { describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/observability/logger";
import { resolveDynamicSitemapEntries, type CacheWrapper } from "./sitemap-dynamic";
import type { InstanceSitemapProvider } from "./types";

// Registro del framework: los proveedores se inyectan por parámetro.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));
vi.mock("@/instance/registry.server", () => ({ instanceServerRegistry: {} }));
vi.mock("next/cache", () => ({ unstable_cache: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// ============================================================================
//  Entradas dinámicas del sitemap (contrato 2.10): el proveedor de la instancia se
//  llama al servir su segmento, con la caché de datos y sus etiquetas; si falla,
//  sus entradas se omiten y el resto del sitemap sale igual.
// ============================================================================

/** Caché que llama directamente y apunta cómo la envolvieron. */
function spyCache(): CacheWrapper & {
  calls: Array<{ key: string[]; options: unknown }>;
} {
  const calls: Array<{ key: string[]; options: unknown }> = [];
  const wrapper = ((load, key, options) => {
    calls.push({ key, options });
    return load;
  }) as CacheWrapper & { calls: typeof calls };
  wrapper.calls = calls;
  return wrapper;
}

const provider = (
  overrides: Partial<InstanceSitemapProvider> = {},
): InstanceSitemapProvider => ({
  id: "fichas",
  tags: ["products"],
  load: async () => [{ path: "/cursos/uno" }],
  ...overrides,
});

describe("resolveDynamicSitemapEntries", () => {
  it("sin proveedores, nada (una instancia sin el campo no cambia)", async () => {
    expect(
      await resolveDynamicSitemapEntries("catalogo", undefined, spyCache()),
    ).toEqual([]);
  });

  it("llama al proveedor de su segmento, con la caché de datos, sus etiquetas y su vida", async () => {
    const cache = spyCache();
    const entries = await resolveDynamicSitemapEntries(
      "catalogo",
      [
        provider({
          revalidate: 600,
          load: async () => [
            {
              path: "/cursos/uno",
              changeFrequency: "weekly",
              priority: 0.7,
              locales: ["es"],
              lastModified: "2026-12-01T10:00:00Z",
            },
          ],
        }),
      ],
      cache,
    );

    expect(entries).toEqual([
      {
        path: "/cursos/uno",
        changeFrequency: "weekly",
        priority: 0.7,
        locales: ["es"],
        lastModified: new Date("2026-12-01T10:00:00Z"),
      },
    ]);
    expect(cache.calls).toEqual([
      {
        key: ["hwe-instance-sitemap", "fichas"],
        options: { tags: ["products"], revalidate: 600 },
      },
    ]);
  });

  it("por defecto publica en `catalogo` con 300 s; otro segmento no lo llama", async () => {
    const load = vi.fn(async () => [{ path: "/cursos/uno" }]);
    const cache = spyCache();

    expect(
      await resolveDynamicSitemapEntries("paginas", [provider({ load })], cache),
    ).toEqual([]);
    expect(load).not.toHaveBeenCalled();

    await resolveDynamicSitemapEntries("catalogo", [provider({ load })], cache);
    expect(cache.calls[0]?.options).toEqual({ tags: ["products"], revalidate: 300 });
  });

  it("un proveedor que lanza se omite con su evento, y los demás siguen", async () => {
    const entries = await resolveDynamicSitemapEntries(
      "catalogo",
      [
        provider({
          id: "roto",
          load: async () => Promise.reject(new Error("CMS caído")),
        }),
        provider({ id: "sano", load: async () => [{ path: "/tienda/vela" }] }),
      ],
      spyCache(),
    );

    expect(entries.map((entry) => entry.path)).toEqual(["/tienda/vela"]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "instance.sitemap.provider_failed",
        provider: "roto",
        err: "CMS caído",
      }),
      expect.any(String),
    );
  });

  it("un proveedor que tarda más del tope se omite", async () => {
    const entries = await resolveDynamicSitemapEntries(
      "catalogo",
      [provider({ load: () => new Promise(() => {}) })],
      spyCache(),
      20,
    );

    expect(entries).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "instance.sitemap.provider_failed" }),
      expect.any(String),
    );
  });

  it("un resultado que no es una lista se omite", async () => {
    const entries = await resolveDynamicSitemapEntries(
      "catalogo",
      [provider({ load: async () => ({ path: "/x" }) as never })],
      spyCache(),
    );

    expect(entries).toEqual([]);
  });

  it.each([
    ["ruta dinámica", { path: "/cursos/[slug]" }],
    ["la home", { path: "/" }],
    ["sin barra inicial", { path: "cursos/uno" }],
    ["idioma desconocido", { path: "/a", locales: ["es", "xx"] }],
    ["sin el idioma por defecto", { path: "/a", locales: ["en"] }],
    ["ruta por idioma inválida", { path: "/a", paths: { en: "sin-barra" } }],
    ["fecha que no es fecha", { path: "/a", lastModified: "ayer" }],
    ["prioridad fuera de rango", { path: "/a", priority: 3 }],
  ])("descarta una entrada mal formada (%s) y deja las buenas", async (_label, bad) => {
    const entries = await resolveDynamicSitemapEntries(
      "catalogo",
      [provider({ load: async () => [bad as never, { path: "/buena" }] })],
      spyCache(),
    );

    expect(entries.map((entry) => entry.path)).toEqual(["/buena"]);
  });

  it.each([
    ["sin etiquetas", { tags: [] }],
    ["id inválido", { id: "Con Espacios" }],
    ["revalidate 0", { revalidate: 0 }],
    ["segmento desconocido", { segment: "tienda" as never }],
  ])("ignora un proveedor mal declarado (%s)", async (_label, overrides) => {
    const load = vi.fn(async () => [{ path: "/a" }]);

    expect(
      await resolveDynamicSitemapEntries(
        "catalogo",
        [provider({ ...overrides, load })],
        spyCache(),
      ),
    ).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });

  it("un id repetido solo cuenta una vez", async () => {
    const entries = await resolveDynamicSitemapEntries(
      "catalogo",
      [
        provider({ load: async () => [{ path: "/a" }] }),
        provider({ load: async () => [{ path: "/b" }] }),
      ],
      spyCache(),
    );

    expect(entries.map((entry) => entry.path)).toEqual(["/a"]);
  });

  it("con la caché de Next por defecto: envuelve la carga con unstable_cache", async () => {
    const { unstable_cache } = await import("next/cache");
    vi.mocked(unstable_cache).mockImplementation(
      ((load: () => unknown) => load) as never,
    );

    const entries = await resolveDynamicSitemapEntries("catalogo", [provider()]);

    expect(entries.map((entry) => entry.path)).toEqual(["/cursos/uno"]);
    expect(unstable_cache).toHaveBeenCalledWith(
      expect.any(Function),
      ["hwe-instance-sitemap", "fichas"],
      { tags: ["products"], revalidate: 300 },
    );
  });
});
