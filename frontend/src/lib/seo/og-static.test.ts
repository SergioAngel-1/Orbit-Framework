import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { OG_VIEWS, viewOgImageUrl } from "./og-static";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

const ROOT = join(__dirname, "..", "..", "..");

describe("og-static", () => {
  it("sin manifiesto de la instancia no hay tarjeta estática: se usa la dinámica", () => {
    expect(viewOgImageUrl("home", "es")).toBeNull();
    expect(viewOgImageUrl("products", "en")).toBeNull();
  });

  it("las vistas del módulo coinciden con las del script generador", () => {
    const script = readFileSync(
      join(ROOT, "scripts", "generate-og-images.mjs"),
      "utf8",
    );
    const block = /const VIEWS = \{([\s\S]*?)\n\};/.exec(script)?.[1] ?? "";
    const declared = [...block.matchAll(/^ {2}"?([a-z-]+)"?: \{/gm)].map((m) => m[1]);
    expect(declared.sort()).toEqual([...OG_VIEWS].sort());
  });
});
