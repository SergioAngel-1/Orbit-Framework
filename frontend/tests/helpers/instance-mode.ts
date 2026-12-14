import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ============================================================================
//  ¿Corren los tests en el repositorio de una INSTANCIA?
//
//  El interruptor del CI es `HWE_INSTANCE` (`true` en una instancia; `false` fuerza el
//  modo framework). Sin la variable —un `npx vitest run` en local—, una instancia se
//  reconoce por su `tools/boundaries.local.json` (sus reglas de frontera): el framework
//  nunca lo tiene. Antes solo valía la variable y una instancia sin ella veía fallar los
//  tests de la política del framework.
// ============================================================================

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

export function isInstanceRepo(
  env: Record<string, string | undefined> = process.env,
  root: string = REPO_ROOT,
): boolean {
  if (env.HWE_INSTANCE === "true") return true;
  if (env.HWE_INSTANCE === "false") return false;
  return existsSync(path.join(root, "tools/boundaries.local.json"));
}

/** Valor para este proceso de tests. */
export const IS_INSTANCE_REPO = isInstanceRepo();
