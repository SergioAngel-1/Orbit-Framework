import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// ============================================================================
//  El registro de la instancia (`src/instance/registry.ts`) está en el grafo del
//  CLIENTE por diseño: lo importan `i18n/routing.ts`, `lib/instance/public-paths.ts`
//  (y con él el `Link` traducido) o `lib/i18n/client-messages.ts`. Turbopack sigue
//  también los `import()` dinámicos, así que cualquier módulo `server-only` que el
//  registro alcance —aunque sea dentro de una función— rompe `next build` con «You're
//  importing a module that depends on "server-only"». Ni Vitest (que lo neutraliza
//  con un stub) ni el type-check lo ven: solo el build.
//
//  Este test recorre el grafo de imports (estáticos, re-exportaciones e `import()`)
//  desde el registro, como haría el bundler, y falla si llega a un módulo que importa
//  `server-only`, con la cadena entera. En el job «contrato» corre con el ejemplo
//  vivo superpuesto y en una instancia, con su registro real. Lo que solo puede
//  ejecutarse en el servidor (los proveedores dinámicos del sitemap) se declara en
//  `src/instance/registry.server.ts`, que el registro normal no puede importar.
// ============================================================================

const SRC = path.resolve(__dirname, "../../src");
const ENTRY = path.join(SRC, "instance/registry.ts");
const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];

/** Especificadores que el bundler sigue: imports y re-exports de valor, e `import()`. */
export function importSpecifiers(source: string): string[] {
  // Fuera comentarios: un `import()` de ejemplo en un comentario no cuenta.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const found: string[] = [];
  const patterns = [
    // import x from "m" · import { a } from "m" · export { a } from "m" · export * from "m"
    /^\s*(import|export)\s+(?!type\b)(?:[^;]*?\sfrom\s+)?["']([^"']+)["']/gm,
    // import("m")
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    // require("m")
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const spec = match[match.length - 1];
      if (spec) found.push(spec);
    }
  }
  return found;
}

/** Ruta del módulo local al que apunta `spec`, o `null` si es un paquete. */
function resolveLocal(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * Primera cadena de imports desde `entry` hasta un módulo con `import "server-only"`,
 * o `null` si no hay ninguna. Los `.json` y los paquetes no se recorren.
 */
export function findServerOnlyChain(entry: string): string[] | null {
  const parents = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (!/\.(m?[jt]sx?)$/.test(file)) continue;
    const specs = importSpecifiers(readFileSync(file, "utf8"));
    if (specs.includes("server-only")) {
      const chain: string[] = [];
      for (let at: string | null = file; at !== null; at = parents.get(at) ?? null) {
        chain.unshift(path.relative(SRC, at));
      }
      return chain;
    }
    for (const spec of specs) {
      const next = resolveLocal(spec, file);
      if (next && !parents.has(next)) {
        parents.set(next, file);
        queue.push(next);
      }
    }
  }
  return null;
}

describe("el registro de la instancia se puede empaquetar para el cliente", () => {
  it("lee los imports como el bundler: valores, re-exports e import(); no los de tipos", () => {
    const specs = importSpecifiers(
      [
        'import "server-only";',
        'import { a } from "@/lib/a";',
        'import type { T } from "@/lib/tipos";',
        'export { b } from "./b";',
        'export type { U } from "./u";',
        'const c = () => import("./c");',
        '// const d = () => import("./d");',
      ].join("\n"),
    );
    expect(specs).toEqual(["server-only", "@/lib/a", "./b", "./c"]);
  });

  it("desde src/instance/registry.ts no se alcanza ningún módulo server-only", () => {
    const chain = findServerOnlyChain(ENTRY);
    expect(
      chain,
      chain
        ? `El registro llega a un módulo server-only y next build fallará:\n  ${[
            ...chain,
          ]
            .reverse()
            .join(
              "\n  ← importado por ",
            )}\nDeclara lo que solo corre en el servidor (p. ej. los proveedores dinámicos ` +
            "del sitemap) en src/instance/registry.server.ts."
        : "",
    ).toBeNull();
  });
});
