import { describe, expect, it, vi } from "vitest";

vi.mock("@/instance/registry", () => ({
  instanceRegistry: { revalidationTags: ["example"] },
}));

import { resolveHweTag, resolveHweTags } from "@/app/api/revalidate/route";

describe("resolveHweTag con tags de la instancia", () => {
  it("acepta un tag declarado en instanceRegistry.revalidationTags", () => {
    expect(resolveHweTag({ tag: "example" })).toBe("example");
  });

  it("sigue aceptando los del núcleo y rechazando el resto", () => {
    expect(resolveHweTag({ tag: "site-config" })).toBe("site-config");
    expect(resolveHweTag({ tag: "otro" })).toBeNull();
  });
});

describe('resolveHweTags: «todas» (`{"tag":"*"}`)', () => {
  it("expande a las del núcleo, `products` y las de la instancia, sin repetir", () => {
    const tags = resolveHweTags({ tag: "*" });
    expect(tags).toContain("site-config");
    expect(tags).toContain("products");
    expect(tags).toContain("example");
    expect(new Set(tags).size).toBe(tags?.length);
  });

  it("un tag suelto sigue siendo una lista de uno; lo desconocido, null", () => {
    expect(resolveHweTags({ tag: "example" })).toEqual(["example"]);
    expect(resolveHweTags({})).toEqual(["site-config"]);
    expect(resolveHweTags({ tag: "otro" })).toBeNull();
    expect(resolveHweTags({ tag: ["*"] })).toBeNull();
    // Sin `tag` sigue siendo `site-config`, como antes: `all` no amplía nada.
    expect(resolveHweTags({ all: true })).toEqual(["site-config"]);
  });
});
