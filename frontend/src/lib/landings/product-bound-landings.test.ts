import { describe, expect, it, vi } from "vitest";
import { editorialProductSlugs } from "./product-bound-landings";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

const config = (editorial: Record<string, unknown>, enabled = true) =>
  ({
    modules: { landings: enabled },
    landings: { registry: "a | A | article\nb | B | article", editorial },
  }) as never;

describe("editorialProductSlugs", () => {
  it("lista los productos de las landings publicadas y registradas", () => {
    const slugs = editorialProductSlugs(
      config({
        a: { published: true, product: " camiseta " },
        b: { published: false, product: "gorra" },
        c: { published: true, product: "no-registrada" },
        d: { published: true },
      }),
    );

    expect(slugs).toEqual(["camiseta"]);
  });

  it("con el módulo apagado no hay ninguno", () => {
    expect(
      editorialProductSlugs(
        config({ a: { published: true, product: "camiseta" } }, false),
      ),
    ).toEqual([]);
  });
});
