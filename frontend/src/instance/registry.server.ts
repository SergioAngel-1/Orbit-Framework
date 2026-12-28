import "server-only";
import type { InstanceServerRegistry } from "@/lib/instance/types";

/**
 * Registro de SERVIDOR de la instancia: lo que solo puede ejecutarse en el servidor.
 *
 * Es de la instancia, como `registry.ts`, y el framework solo trae este registro vacío. La
 * diferencia: `registry.ts` acaba en el bundle del cliente (lo leen el routing y el `Link`
 * traducido), así que no puede alcanzar código `server-only` ni siquiera con un `import()`
 * perezoso; este módulo sí, porque solo lo importan módulos de servidor del núcleo
 * (`serverOnlyModules.importers` en `tools/boundaries.json`). Ningún otro fichero puede importarlo (regla
 * «Registro de servidor» de ESLint).
 *
 * - `sitemap.dynamic`: proveedores de entradas del sitemap calculadas al pedirse (fichas del
 *   CMS sin redesplegar). Ejemplo en `examples/instance-minimal/`:
 *   `{ id: "catalogo", tags: ["products"], load: sitemapEntries }`, con `sitemapEntries`
 *   importado de tu `lib/` (puede leer WordPress con `fetchGraphQL` o `getSiteConfig`).
 * - `cartSource`: de dónde llegó quien compra, para el módulo `abandoned-carts` (ver `CartSource`).
 */
export const instanceServerRegistry: InstanceServerRegistry = {};
