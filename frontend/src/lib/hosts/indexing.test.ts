import { describe, expect, it } from "vitest";
import { closedPageMetadata, isClosedScope, structuredDataAllowed } from "./indexing";

const ENV = {
  HWE_HOSTS: JSON.stringify({
    main: ["tienda.example"],
    scopes: {
      norte: { hosts: ["norte.tienda.example"], class: "store" },
      sur: { hosts: ["sur.tienda.example"], class: "closed" },
    },
  }),
};

describe("indexación por ámbito", () => {
  it("solo el cerrado deja de emitir datos estructurados de producto", () => {
    expect(structuredDataAllowed(null, ENV)).toBe(true);
    expect(structuredDataAllowed("norte", ENV)).toBe(true);
    expect(structuredDataAllowed("sur", ENV)).toBe(false);
    expect(isClosedScope("sur", {})).toBe(false);
  });

  it("los metadatos del cerrado son noindex, sin Open Graph ni canónica", () => {
    const meta = closedPageMetadata("Acceso");
    expect(meta.title).toBe("Acceso");
    expect(meta.robots).toMatchObject({ index: false, follow: false });
    expect(meta.openGraph).toBeNull();
    expect(meta.twitter).toBeNull();
    expect(meta.alternates).toBeNull();
  });
});
