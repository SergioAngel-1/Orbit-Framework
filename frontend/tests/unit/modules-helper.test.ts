import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  absentModuleNote,
  describeWithModule,
  isModulePresent,
  moduleMainFile,
} from "../helpers/modules";

// ============================================================================
//  tests/helpers/modules.ts: los tests de un módulo retirado del disco (tools/modules.mjs)
//  se saltan con el motivo, nunca pasan ni fallan. Se simula una instancia en un directorio
//  temporal: un módulo solo con su README.md (como lo deja el sparse-checkout) y otro entero.
// ============================================================================

const root = mkdtempSync(path.join(tmpdir(), "hwe-modules-helper-"));
const plugins = path.join(root, "backend/wp-content/plugins");
mkdirSync(path.join(plugins, "hwe-retirado"), { recursive: true });
mkdirSync(path.join(plugins, "hwe-presente"), { recursive: true });
writeFileSync(path.join(plugins, "hwe-retirado/README.md"), "# retirado");
writeFileSync(path.join(plugins, "hwe-presente/hwe-presente.php"), "<?php");

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("isModulePresent", () => {
  it("un módulo solo con su README.md está ausente; con su archivo principal, presente", () => {
    expect(isModulePresent("retirado", root)).toBe(false);
    expect(isModulePresent("inexistente", root)).toBe(false);
    expect(isModulePresent("presente", root)).toBe(true);
    expect(moduleMainFile("retirado", root)).toBe(
      path.join(plugins, "hwe-retirado/hwe-retirado.php"),
    );
  });

  it("el motivo nombra el módulo y el archivo que falta", () => {
    expect(absentModuleNote("loyalty")).toContain(
      "plugins/hwe-loyalty/hwe-loyalty.php",
    );
  });
});

// Lo que ejecuta cada bloque. Se comprueba en el último test del fichero (Vitest corre
// los tests de un fichero en orden).
const ran: string[] = [];

describeWithModule(
  "retirado",
  "bloque de un módulo retirado",
  () => {
    it("se salta con el motivo", ({ task }) => {
      ran.push(task.name);
      throw new Error("No debe ejecutarse: el módulo no está en disco.");
    });
  },
  root,
);

describeWithModule(
  "presente",
  "bloque de un módulo presente",
  () => {
    it("se ejecuta", ({ task }) => {
      ran.push(task.name);
    });
  },
  root,
);

describe("describeWithModule", () => {
  it("ejecuta el bloque del módulo presente y salta el del retirado, con su motivo", ({
    task,
  }) => {
    expect(ran).toEqual(["se ejecuta"]);
    const block = task.file.tasks.find(
      (t) => t.name === "bloque de un módulo retirado",
    );
    const skipped = block?.type === "suite" ? block.tasks[0] : undefined;
    expect(skipped?.result?.state).toBe("skip");
    // `note` (el motivo de `ctx.skip`) llega en el resultado aunque `TaskResult` no lo tipe.
    const result = skipped?.result as { note?: string } | undefined;
    expect(result?.note).toBe(absentModuleNote("retirado"));
  });
});
