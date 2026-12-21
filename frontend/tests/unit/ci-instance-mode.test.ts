import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// ============================================================================
//  CI del núcleo dentro del repo de una instancia.
//
//  `.github/**` es núcleo y la instancia no lo edita (docs/UPGRADE.md §1). Pero tres
//  jobs del CI solo tienen sentido en el repositorio del framework:
//
//   · `anti-instance` persigue justo los tokens que el código de la instancia lleva.
//   · `contract` superpone `examples/instance-minimal/` al repo y PISA el
//     `registry.ts` y los `mu-plugins/instance/` de la instancia: probaría otra cosa.
//   · `mono-language` reescribe `routing.ts`, que en una instancia es suyo.
//
//  El modo lo decide el job `mode`: la variable de repositorio `HWE_INSTANCE` manda si
//  vale `true` o `false`; sin ella, el repo es una instancia si tiene
//  `tools/boundaries.local.json` (la misma regla que `tests/helpers/instance-mode.ts`).
//  El CI se dispara en `main` y en `master` (la rama por defecto de algunas instancias).
//  Se lee como texto y el script del job se ejecuta de verdad con `sh`.
// ============================================================================

const ci = readFileSync(
  fileURLToPath(new URL("../../../.github/workflows/ci.yml", import.meta.url)),
  "utf8",
);

/** El bloque de un job (desde `  <job>:` hasta el siguiente job de primer nivel). */
function job(name: string): string {
  const start = ci.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThanOrEqual(0);
  const rest = ci.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** El shell del paso «Decidir el modo» (las líneas indentadas bajo `run: |`). */
function modeScript(): string {
  const block = job("mode");
  const marker = "        run: |\n";
  const start = block.indexOf(marker);
  expect(start, "run del job mode").toBeGreaterThanOrEqual(0);
  const lines: string[] = [];
  for (const line of block.slice(start + marker.length).split("\n")) {
    if (line.trim() !== "" && !line.startsWith("          ")) break;
    lines.push(line.slice(10));
  }
  return lines.join("\n");
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Ejecuta el script del job `mode` en un repo de pega y devuelve su salida. */
function decide(variable: string, withLocalBoundaries: boolean): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hwe-ci-mode-"));
  dirs.push(dir);
  if (withLocalBoundaries) {
    mkdirSync(path.join(dir, "tools"));
    writeFileSync(path.join(dir, "tools/boundaries.local.json"), "{}");
  }
  const output = path.join(dir, "github-output");
  writeFileSync(output, "");
  const result = spawnSync("sh", ["-c", modeScript()], {
    cwd: dir,
    // Entorno mínimo a propósito: el paso del CI solo ve estas variables.
    env: {
      PATH: process.env.PATH,
      HWE_INSTANCE_VAR: variable,
      GITHUB_OUTPUT: output,
    } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  return readFileSync(output, "utf8").trim();
}

describe("CI: se dispara en la rama por defecto de cualquier repo", () => {
  it.each(["push", "pull_request"])("%s en main y en master", (event) => {
    const trigger = ci.slice(ci.indexOf(`\n  ${event}:\n`) + 1);
    expect(trigger).toMatch(
      new RegExp(`^ {2}${event}:\\n {4}branches: \\[main, master\\]`),
    );
  });
});

describe("CI: el job `mode` decide framework o instancia", () => {
  it("lee la variable de repositorio por `env:`, nunca interpolada en el shell", () => {
    expect(job("mode")).toContain("HWE_INSTANCE_VAR: ${{ vars.HWE_INSTANCE }}");
    expect(modeScript()).not.toContain("${{");
  });

  it("publica la decisión como salida del job", () => {
    expect(job("mode")).toContain("instance: ${{ steps.mode.outputs.instance }}");
  });

  it.each([
    ["true", false, "instance=true"],
    ["true", true, "instance=true"],
    ["false", true, "instance=false"],
    ["false", false, "instance=false"],
    ["", true, "instance=true"],
    ["", false, "instance=false"],
    // Cualquier otro valor cuenta como ausente: decide el fichero.
    ["yes", false, "instance=false"],
    ["yes", true, "instance=true"],
  ])(
    "HWE_INSTANCE=%j con boundaries.local.json=%s → %s",
    (variable, file, expected) => {
      expect(decide(variable, file)).toBe(expected);
    },
  );

  it("el checkout del job trae `tools/`, donde vive el fichero que mira", () => {
    expect(job("mode")).toMatch(/sparse-checkout: tools\n/);
  });
});

describe("CI: los jobs leen el modo del job `mode`", () => {
  it.each(["anti-instance", "contract", "mono-language"])(
    "el job %s solo corre en el repositorio del framework",
    (name) => {
      const block = job(name);
      expect(block).toMatch(/^ {4}needs: mode$/m);
      expect(block).toContain("if: ${{ needs.mode.outputs.instance != 'true' }}");
      // Ningún job decide ya por la variable cruda: sin ella, una instancia con
      // `boundaries.local.json` correría la puerta anti-instancia contra su código.
      expect(block).not.toContain("vars.HWE_INSTANCE");
    },
  );

  it.each(["frontend", "e2e"])(
    "el job %s recibe el modo para que sus tests se adapten",
    (name) => {
      // `gitignore.test.ts` describe la política del FRAMEWORK (carpeta de instancia
      // ignorada, patrón de plugins comentado); en una instancia eso es al revés.
      const block = job(name);
      expect(block).toMatch(/^ {4}needs: mode$/m);
      expect(block).toMatch(
        /^ {6}HWE_INSTANCE: \$\{\{ needs\.mode\.outputs\.instance \}\}$/m,
      );
    },
  );

  it("ningún job fuera de `mode` lee `vars.HWE_INSTANCE`", () => {
    expect(ci.match(/vars\.HWE_INSTANCE/g)).toHaveLength(1);
  });

  it("el valor de la variable es el literal `true`, como lee el resto del núcleo", () => {
    const instructions = readFileSync(
      fileURLToPath(new URL("../../../docs/CREATE_INSTANCE.md", import.meta.url)),
      "utf8",
    );
    expect(instructions).toContain("HWE_INSTANCE=true");
  });
});
