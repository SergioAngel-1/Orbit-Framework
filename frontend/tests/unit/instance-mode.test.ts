import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isInstanceRepo } from "../helpers/instance-mode";

// ============================================================================
//  Modo instancia de los tests sin variable de entorno.
//
//  `HWE_INSTANCE=true` solo llegaba por el entorno (la fija el CI desde la variable del
//  repositorio): en el repositorio de una instancia, un `npx vitest run` a secas fallaba
//  en los tests que comprueban la política del framework (`.gitignore`, redacción del
//  starter). Una instancia ya se reconoce por su `tools/boundaries.local.json`.
// ============================================================================

const roots: string[] = [];
function repo(withLocalBoundaries: boolean): string {
  const root = mkdtempSync(path.join(tmpdir(), "hwe-instance-mode-"));
  roots.push(root);
  mkdirSync(path.join(root, "tools"));
  if (withLocalBoundaries) {
    writeFileSync(path.join(root, "tools/boundaries.local.json"), '{"rules":[]}');
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("isInstanceRepo", () => {
  it("HWE_INSTANCE=true manda, como en el CI", () => {
    expect(isInstanceRepo({ HWE_INSTANCE: "true" }, repo(false))).toBe(true);
  });

  it("sin la variable, tools/boundaries.local.json lo delata", () => {
    expect(isInstanceRepo({}, repo(true))).toBe(true);
  });

  it("el framework (sin la variable ni el fichero) no es una instancia", () => {
    expect(isInstanceRepo({}, repo(false))).toBe(false);
  });

  it("HWE_INSTANCE=false fuerza el modo framework aunque exista el fichero", () => {
    expect(isInstanceRepo({ HWE_INSTANCE: "false" }, repo(true))).toBe(false);
  });

  // Solo tiene sentido en el repositorio del framework: en una instancia el fichero existe.
  it.skipIf(isInstanceRepo(process.env))(
    "este repositorio (el framework) no tiene boundaries.local.json",
    () => {
      expect(isInstanceRepo({})).toBe(false);
    },
  );
});
