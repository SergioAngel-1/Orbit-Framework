import { describe, expect, it } from "vitest";
import { Linter } from "eslint";
// La config real del repo: si la regla cambia, este test lo nota.
import eslintConfig from "../../eslint.config.mjs";

const linter = new Linter();
// La config usa valores de regla sin tipar (`"warn"`, mensajes), que el tipo
// `Linter.Config` no acepta tal cual: el cast es solo de tipos, el contenido es
// la config real que usa `npm run lint`.
const config = eslintConfig as unknown as Linter.Config[];

/** Errores de la regla de frontera al lintar `code` como si viviera en `filename`. */
function boundaryErrors(code: string, filename: string): string[] {
  const messages = linter.verify(code, config, filename);
  return messages
    .filter((m) => m.ruleId === "no-restricted-imports" && m.severity === 2)
    .map((m) => m.message);
}

// La frontera núcleo/instancia (AGENTS.md §1.1): el núcleo no puede depender de
// código de instancia. Se comprueba con la config real, no con una copia.
describe("ESLint: frontera núcleo/instancia", () => {
  it("rechaza importar @/instance/** desde el núcleo (salvo el registro)", () => {
    expect(
      boundaryErrors(
        "import { algo } from '@/instance/lib/algo';",
        "src/lib/ejemplo.ts",
      ),
    ).toHaveLength(1);
    expect(
      boundaryErrors(
        "import type { Algo } from '@/instance/lib/tipos';",
        "src/lib/ejemplo.ts",
      ),
    ).toHaveLength(1);
  });

  it("permite la única puerta: @/instance/registry", () => {
    expect(
      boundaryErrors(
        "import { instanceRegistry } from '@/instance/registry';",
        "src/lib/ejemplo.ts",
      ),
    ).toHaveLength(0);
    expect(
      boundaryErrors(
        "import { instanceRegistry } from '@/instance/registry';",
        "src/app/api/revalidate/route.ts",
      ),
    ).toHaveLength(0);
  });

  it("también aplica en app/api, proxy.ts y components/ui", () => {
    for (const filename of [
      "src/app/api/ejemplo/route.ts",
      "src/proxy.ts",
      "src/components/ui/boton.tsx",
    ]) {
      expect(
        boundaryErrors("import { algo } from '@/instance/lib/algo';", filename),
      ).toHaveLength(1);
    }
  });

  it("no aplica fuera del núcleo (una vista de instancia puede usar instance/lib)", () => {
    expect(
      boundaryErrors(
        "import { algo } from '@/instance/lib/algo';",
        "src/app/[locale]/ejemplo/page.tsx",
      ),
    ).toHaveLength(0);
  });

  it("sigue rechazando components/** (salvo ui/) desde el núcleo", () => {
    expect(
      boundaryErrors(
        "import { Card } from '@/components/products/card';",
        "src/lib/ejemplo.ts",
      ),
    ).toHaveLength(1);
    expect(
      boundaryErrors(
        "import { Button } from '@/components/ui/button';",
        "src/lib/ejemplo.ts",
      ),
    ).toHaveLength(0);
  });

  it("deja a las rutas BFF de la instancia (app/api/instance) importar su código", () => {
    expect(
      boundaryErrors(
        "import { algo } from '@/instance/lib/algo';",
        "src/app/api/instance/ejemplo/route.ts",
      ),
    ).toHaveLength(0);
    expect(
      boundaryErrors(
        "import { algo } from '@/instance/lib/algo';",
        "src/app/api/store/cart/route.ts",
      ),
    ).toHaveLength(1);
  });
});

/** Errores de importar el registro de servidor (estático o con `import()`). */
function serverRegistryErrors(code: string, filename: string): string[] {
  return linter
    .verify(code, config, filename)
    .filter(
      (m) =>
        (m.ruleId === "no-restricted-imports" || m.ruleId === "no-restricted-syntax") &&
        m.severity === 2,
    )
    .map((m) => m.message);
}

// El registro de servidor de la instancia (`src/instance/registry.server.ts`) lleva
// `server-only`: solo los módulos de servidor del núcleo que lista `tools/boundaries.json`
// pueden importarlo. Desde cualquier otro fichero acabaría en el bundle del cliente.
describe("ESLint: registro de servidor de la instancia", () => {
  const STATIC = "import { instanceServerRegistry } from '@/instance/registry.server';";

  it("solo lo importa el módulo de servidor del núcleo que lo lee", () => {
    expect(
      serverRegistryErrors(STATIC, "src/lib/instance/sitemap-dynamic.ts"),
    ).toHaveLength(0);
  });

  it("lo rechaza en el núcleo, en la instancia y en componentes, también con import()", () => {
    for (const filename of [
      "src/lib/seo/otro.ts",
      "src/app/[locale]/page.tsx",
      "src/i18n/routing.ts",
      "src/instance/registry.ts",
      "src/instance/lib/algo.ts",
      "src/components/cabecera.tsx",
      "src/app/api/instance/ruta/route.ts",
    ]) {
      expect(serverRegistryErrors(STATIC, filename), filename).not.toHaveLength(0);
      expect(
        serverRegistryErrors(
          "const m = () => import('@/instance/registry.server');",
          filename,
        ),
        filename,
      ).not.toHaveLength(0);
    }
    expect(
      serverRegistryErrors(
        "import { x } from './registry.server';",
        "src/instance/registry.ts",
      ),
    ).not.toHaveLength(0);
    expect(
      serverRegistryErrors(
        "const m = () => import('../registry.server');",
        "src/instance/lib/a.ts",
      ),
    ).not.toHaveLength(0);
  });

  it("el módulo que lo lee sigue sin poder importar el resto de la instancia", () => {
    expect(
      serverRegistryErrors(
        "import { algo } from '@/instance/lib/algo';",
        "src/lib/instance/sitemap-dynamic.ts",
      ),
    ).toHaveLength(1);
  });

  it("los tests sí pueden importarlo (no van al bundle)", () => {
    expect(
      serverRegistryErrors(STATIC, "src/instance/example-registry.test.ts"),
    ).toHaveLength(0);
  });
});
