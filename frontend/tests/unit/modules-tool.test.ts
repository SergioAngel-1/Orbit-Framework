import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  brokenDependencies,
  computePlan,
  coreModules,
  excludedFromPatterns,
  isOwnPatternSet,
  readSelection,
  requiresPlugins,
  sparsePatterns,
} from "../../../tools/modules/plan.mjs";
import { absentModuleNote, isModulePresent } from "../helpers/modules";

// ============================================================================
//  tools/modules.mjs: qué plugins de módulo lleva una instancia en disco.
//
//  La fuente de verdad es `modules` de instance.config.json (la misma que `wp hwe setup`).
//  Aquí, la parte pura: qué módulos son del framework, qué se excluye y con qué patrones
//  de sparse-checkout. El recorrido con git real (merge de una release incluido) lo prueba
//  `tools/tests/modules.test.sh`.
// ============================================================================

const ROOT = path.resolve(__dirname, "../../..");
const PLUGINS = path.join(ROOT, "backend/wp-content/plugins");

describe("coreModules", () => {
  it("toma los hwe-<id>/hwe-<id>.php versionados y deja fuera los de instancia", () => {
    expect(
      coreModules([
        "backend/wp-content/plugins/hwe-loyalty/hwe-loyalty.php",
        "backend/wp-content/plugins/hwe-loyalty/includes/Admin/Menu.php",
        "backend/wp-content/plugins/hwe-banners/hwe-banners.php",
        "backend/wp-content/plugins/hwe-instance-tienda/hwe-instance-tienda.php",
        "backend/wp-content/plugins/hwe-raro/otro.php",
        "docs/hwe-x/hwe-x.php",
      ]),
    ).toEqual(["banners", "loyalty"]);
  });

  it("coincide con el catálogo del núcleo en PHP (Modules::CORE_IDS)", () => {
    const php = readFileSync(
      path.join(ROOT, "backend/wp-content/mu-plugins/hwe-control-center/Modules.php"),
      "utf8",
    );
    const block = /CORE_IDS = \[([\s\S]*?)\];/.exec(php)?.[1] ?? "";
    const ids = [...block.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]).sort();
    const onDisk = readdirSync(PLUGINS)
      .filter((d) => d.startsWith("hwe-") && !d.startsWith("hwe-instance-"))
      .map((d) => `backend/wp-content/plugins/${d}/${d}.php`);
    expect(coreModules(onDisk)).toEqual(ids);
  });

  it("cada módulo del framework tiene README.md (queda en disco cuando no se elige)", () => {
    for (const d of readdirSync(PLUGINS).filter(
      (x) => x.startsWith("hwe-") && !x.startsWith("hwe-instance-"),
    )) {
      expect(readdirSync(path.join(PLUGINS, d)), d).toContain("README.md");
    }
  });
});

describe("readSelection", () => {
  it("sin la clave `modules` no hay elección", () => {
    const r = readSelection({ brand: {} });
    expect(r.ok).toBe(false);
  });

  it("rechaza lo que no es una lista de textos", () => {
    expect(readSelection({ modules: "shipping" }).ok).toBe(false);
    expect(readSelection({ modules: ["shipping", 3] }).ok).toBe(false);
    expect(readSelection([]).ok).toBe(false);
  });

  it("devuelve la lista sin duplicados", () => {
    expect(readSelection({ modules: ["shipping", "shipping", "consent-log"] })).toEqual(
      {
        ok: true,
        modules: ["shipping", "consent-log"],
      },
    );
  });

  it("una lista vacía es una elección: ningún módulo", () => {
    expect(readSelection({ modules: [] })).toEqual({ ok: true, modules: [] });
  });
});

describe("computePlan y sparsePatterns", () => {
  const core = ["banners", "consent-log", "loyalty", "shipping"];

  it("separa elegidos, excluidos e ids de la instancia", () => {
    expect(computePlan(core, ["shipping", "consent-log", "propio"])).toEqual({
      chosen: ["consent-log", "shipping"],
      excluded: ["banners", "loyalty"],
      foreign: ["propio"],
    });
  });

  it("excluye el contenido de cada carpeta salvo su README", () => {
    expect(sparsePatterns(["loyalty"])).toEqual([
      "/*",
      "!/backend/wp-content/plugins/hwe-loyalty/*",
      "/backend/wp-content/plugins/hwe-loyalty/README.md",
    ]);
  });

  it("reconoce sus propios patrones y no los ajenos", () => {
    const own = sparsePatterns(["banners", "loyalty"]);
    expect(isOwnPatternSet(own)).toBe(true);
    expect(excludedFromPatterns(own)).toEqual(["banners", "loyalty"]);
    expect(isOwnPatternSet(["/*"])).toBe(true);
    expect(isOwnPatternSet(["/*", "!/docs/"])).toBe(false);
    expect(isOwnPatternSet(["/frontend/"])).toBe(false);
  });
});

describe("dependencias (Requires Plugins)", () => {
  it("lee la cabecera del plugin", () => {
    expect(
      requiresPlugins(
        "<?php\n/**\n * Plugin Name: X\n * Requires Plugins: woocommerce, hwe-shipping\n */",
      ),
    ).toEqual(["woocommerce", "hwe-shipping"]);
    expect(requiresPlugins("<?php\n/** Plugin Name: X */")).toEqual([]);
  });

  it("señala el plugin que se queda sin un módulo excluido", () => {
    expect(
      brokenDependencies(
        {
          "hwe-instance-tienda": " * Requires Plugins: woocommerce, hwe-loyalty",
          "hwe-shipping": " * Requires Plugins: woocommerce",
        },
        ["loyalty", "banners"],
      ),
    ).toEqual([{ plugin: "hwe-instance-tienda", module: "loyalty" }]);
  });

  it("los módulos del framework solo exigen WooCommerce: ninguna elección rompe a otro", async (ctx) => {
    const modules = readdirSync(PLUGINS)
      .filter((x) => x.startsWith("hwe-") && !x.startsWith("hwe-instance-"))
      .map((d) => d.slice("hwe-".length));
    // En una instancia, los módulos retirados (tools/modules.mjs) no tienen cabecera que leer:
    // se comprueban los que están en disco, cada ausente queda anotado con el motivo, y el
    // test se salta si no queda ninguno.
    const present = modules.filter((id) => isModulePresent(id));
    for (const id of modules.filter((m) => !present.includes(m))) {
      await ctx.annotate(`sin comprobar: ${absentModuleNote(id)}`);
    }
    ctx.skip(present.length === 0, "ningún módulo del framework en disco");
    for (const d of present.map((id) => `hwe-${id}`)) {
      const deps = requiresPlugins(
        readFileSync(path.join(PLUGINS, d, `${d}.php`), "utf8"),
      );
      expect(
        deps.filter((s) => s.startsWith("hwe-")),
        d,
      ).toEqual([]);
    }
  });
});
