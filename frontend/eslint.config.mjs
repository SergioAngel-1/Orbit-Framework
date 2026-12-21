// ============================================================================
//  ESLint flat config (ESLint 10 + eslint-config-next 16).
//
//  Next 16 elimina el comando `next lint`; el linting se ejecuta con la CLI de
//  ESLint (`eslint .`, ver package.json) usando este "flat config".
//
//  eslint-config-next 16 exporta arrays flat NATIVOS: se importan y spreadean
//  directamente. No uses FlatCompat/extends con ellos — sus objetos plugin son
//  circulares por diseño y el validador eslintrc revienta al procesarlos.
// ============================================================================

import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";
import jsxA11y from "eslint-plugin-jsx-a11y";
import {
  eslintBoundary,
  eslintServerOnly,
  loadBoundaries,
  loadServerOnlyModules,
} from "../tools/boundaries.mjs";

// Qué ficheros son núcleo sale del manifiesto común (`tools/boundaries.json`),
// el mismo que usa la comprobación de actualización: una sola lista que mantener.
const boundary = eslintBoundary(loadBoundaries());
// Módulos de la instancia solo de servidor (`serverOnlyModules`): el registro de servidor.
const serverOnly = eslintServerOnly(loadServerOnlyModules());

const COMPONENTS_PATTERN = {
  group: ["@/components/**", "!@/components/ui", "!@/components/ui/**"],
  message:
    "El núcleo del framework no puede importar código de instancia (components/**, salvo ui/). Mueve el tipo/lógica a lib/ o invierte la dependencia.",
};
const INSTANCE_PATTERN = {
  group: ["@/instance/**", "!@/instance/registry"],
  message:
    "El núcleo solo puede leer la instancia vía @/instance/registry (InstanceRegistry). Importa el dato desde lib/ o declara el campo en el registro.",
};
/** Prohíbe importar un módulo solo de servidor de la instancia. */
const serverOnlyPatterns = serverOnly.map((module) => ({
  group: module.patterns,
  message: `${module.specifier} lleva "server-only": solo pueden importarlo los módulos de servidor del núcleo que lista tools/boundaries.json (serverOnlyModules). Desde aquí acabaría en el bundle del cliente y rompería next build.`,
}));

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "next-env.d.ts",
      "coverage/**",
      "tests/stubs/**",
      // Informes generados por Playwright (ignorados por git): el visor de
      // trazas es JS minificado y, sin esto, el lint LOCAL daba cientos de
      // errores que el CI —que nunca tiene estas carpetas— no ve.
      "playwright-report/**",
      "test-results/**",
      "blob-report/**",
    ],
  },
  ...coreWebVitals,
  ...typescript,
  // eslint-config-next solo activa un subconjunto curado de jsx-a11y (6
  // reglas). Se añaden aquí las reglas del preset "recommended" del plugin
  // (explícito como devDependency, no implícito vía el node_modules anidado de
  // eslint-config-next) para dar feedback de accesibilidad en build-time además
  // de los axe-core E2E. No se re-declara `plugins`: Next ya registra su propia
  // instancia de "jsx-a11y" y ESLint no permite dos objetos de plugin distintos
  // bajo el mismo nombre.
  {
    files: ["**/*.{ts,tsx}"],
    // Los mocks de test (p. ej. un <Link> stub que cae a href="#") no son UI
    // real servida a usuarios: no se les exige semántica de accesibilidad.
    ignores: ["**/*.test.{ts,tsx}"],
    rules: jsxA11y.flatConfigs.recommended.rules,
  },
  // eslint-plugin-react-hooks v7 marca como error el patrón "leer estado
  // solo-navegador tras montar" (setState síncrono en un efecto). Es un aviso
  // de rendimiento, no un bug de corrección: se deja visible como warning para
  // ir migrando esos efectos sin bloquear la CI.
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "react-hooks/set-state-in-effect": "warn",
    },
  },
  // ── Registro de servidor ───────────────────────────────────────────────────
  // `src/instance/registry.server.ts` lleva `server-only`: solo lo importan los módulos
  // de servidor del núcleo que lista `tools/boundaries.json` (y los tests). Cualquier
  // otro fichero podría acabar en el bundle del cliente (el registro normal ya está
  // en él), y Turbopack sigue también los `import()` perezosos.
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs}"],
    ignores: [
      "**/*.test.{ts,tsx}",
      "tests/**",
      ...serverOnly.flatMap((module) => module.importers),
    ],
    rules: {
      "no-restricted-imports": ["error", { patterns: serverOnlyPatterns }],
      // `no-restricted-imports` no mira los `import()`; el bundler sí los sigue.
      "no-restricted-syntax": [
        "error",
        ...serverOnly.map((module) => ({
          selector: `ImportExpression[source.value=/(^|\\/)${module.specifier
            .split("/")
            .pop()
            .replace(/\./g, "\\.")}$/]`,
          message: `${module.specifier} lleva "server-only": tampoco se importa con import() fuera de los módulos de servidor del núcleo (tools/boundaries.json, serverOnlyModules).`,
        })),
      ],
    },
  },
  // ── Frontera núcleo/instancia (AGENTS.md §1.1) ─────────────────────────────
  // El núcleo del framework (lib/, app/api/, proxy, primitivas ui/) NO puede
  // depender de código de instancia (components/** salvo ui/, instance/** salvo
  // su registro). Los `import type` también cuentan: el contrato de tipos del
  // núcleo debe vivir en el núcleo. La única puerta es `@/instance/registry`
  // (datos del `InstanceRegistry`, nunca componentes). Las rutas BFF propias de
  // la instancia (`app/api/instance/**`) quedan fuera: son código de instancia.
  {
    files: boundary.files,
    ignores: boundary.ignores,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [...serverOnlyPatterns, COMPONENTS_PATTERN, INSTANCE_PATTERN],
        },
      ],
    },
  },
  // Los módulos de servidor del núcleo que SÍ pueden importar el registro de servidor (y,
  // como núcleo, siguen sin poder importar el resto de la instancia).
  ...serverOnly.map((module) => ({
    files: module.importers,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            COMPONENTS_PATTERN,
            {
              ...INSTANCE_PATTERN,
              group: [...INSTANCE_PATTERN.group, `!${module.specifier}`],
            },
          ],
        },
      ],
    },
  })),
];

export default eslintConfig;
