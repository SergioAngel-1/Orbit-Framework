import { describe, it, expect, vi } from "vitest";
import { resolveHweTag } from "@/app/api/revalidate/route";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

describe("resolveHweTag", () => {
  it("acepta los tags del núcleo", () => {
    expect(resolveHweTag({ tag: "site-config" })).toBe("site-config");
    expect(resolveHweTag({ tag: "banners" })).toBe("banners");
    expect(resolveHweTag({ tag: "posts" })).toBe("posts");
    expect(resolveHweTag({ tag: "menus" })).toBe("menus");
  });

  it("acepta `products`: la traducción de una categoría lo invalida desde WordPress", () => {
    expect(resolveHweTag({ tag: "products" })).toBe("products");
  });

  it("usa site-config por defecto cuando falta el tag", () => {
    expect(resolveHweTag({})).toBe("site-config");
    expect(resolveHweTag({ source: "x" })).toBe("site-config");
  });

  it("devuelve null ante un tag desconocido o body inválido", () => {
    expect(resolveHweTag({ tag: "otro" })).toBeNull();
    expect(resolveHweTag(null)).toBeNull();
    expect(resolveHweTag("no-objeto")).toBeNull();
  });
});
