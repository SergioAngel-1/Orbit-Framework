import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe } from "vitest";

// ============================================================================
//  ¿Está en disco el plugin de un módulo del framework?
//
//  En una instancia, `node tools/modules.mjs apply` deja cada módulo no elegido solo con su
//  README.md (docs/CREATE_INSTANCE.md §3). Los tests que leen el código de ese plugin se
//  SALTAN con el motivo (nunca pasan ni fallan): `describeWithModule` en vez de `describe`.
//  Criterio de «ausente»: no existe `backend/wp-content/plugins/hwe-<id>/hwe-<id>.php`. En el
//  repo del framework están todos, así que allí no se salta nada. El lado PHP hace lo mismo
//  en backend/tests/Modules.php.
// ============================================================================

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

/** Ruta del archivo principal del módulo `<id>` (sin el prefijo `hwe-`). */
export function moduleMainFile(id: string, root: string = REPO_ROOT): string {
  return path.join(root, "backend/wp-content/plugins", `hwe-${id}`, `hwe-${id}.php`);
}

export function isModulePresent(id: string, root: string = REPO_ROOT): boolean {
  return existsSync(moduleMainFile(id, root));
}

/** Motivo del salto, el que muestra el reporter junto a cada test saltado. */
export function absentModuleNote(id: string): string {
  return `módulo «${id}» fuera del disco (no existe plugins/hwe-${id}/hwe-${id}.php; tools/modules.mjs)`;
}

/**
 * `describe` de un bloque que depende del código del módulo `id`. Sin el módulo en disco,
 * cada test del bloque se salta con `absentModuleNote(id)`: el bloque se sigue declarando
 * (mismo número de tests), pero ninguno se ejecuta. Lo que lea el plugin debe hacerse DENTRO
 * de los tests o de sus hooks, no al cargar el fichero.
 */
export function describeWithModule(
  id: string,
  name: string,
  fn: () => void,
  root: string = REPO_ROOT,
): void {
  describe(name, () => {
    if (!isModulePresent(id, root)) {
      beforeEach((ctx) => {
        ctx.skip(absentModuleNote(id));
      });
    }
    fn();
  });
}
