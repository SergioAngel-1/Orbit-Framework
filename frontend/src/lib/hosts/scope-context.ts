import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// ============================================================================
//  Ámbito de la petición en curso (AsyncLocalStorage).
//
//  Los clientes de WordPress (`graphql-client`, `client`, `store-client`,
//  `wpFetch`) leen `currentScope()` y, si no es el principal, mandan la cabecera
//  `X-HWE-Scope`. WordPress solo la cree con el secreto interno del BFF.
//
//  Quién lo fija:
//   - los Route Handlers, con `withHostScope` (`lib/hosts/route.ts`), a partir
//     del `Host` de la petición;
//   - las páginas de una tienda (árbol de la instancia bajo `HOST_SCOPE_SEGMENT`),
//     con `runWithScope(params.<ámbito>, …)` alrededor de sus lecturas.
//
//  Fuera de un `runWithScope`, el ámbito es el principal (`null`): sin mapa de
//  hosts, nada cambia.
// ============================================================================

interface ScopeStore {
  scope: string | null;
}

const storage = new AsyncLocalStorage<ScopeStore>();

/** Ejecuta `fn` con `scope` como ámbito de la petición (`null` = principal). */
export function runWithScope<T>(scope: string | null, fn: () => T): T {
  return storage.run({ scope }, fn);
}

/** Ámbito de la petición en curso; `null` = principal. */
export function currentScope(): string | null {
  return storage.getStore()?.scope ?? null;
}

/** Cabecera con la que el BFF le dice a WordPress el ámbito. */
export const SCOPE_HEADER = "X-HWE-Scope";

/** Cabeceras de ámbito para una llamada a WordPress (vacías en el principal). */
export function scopeHeaders(
  scope: string | null = currentScope(),
): Record<string, string> {
  return scope ? { [SCOPE_HEADER]: scope } : {};
}

/** ¿Se fijó un ámbito para esta ejecución (`runWithScope`)? */
export function hasScopeContext(): boolean {
  return storage.getStore() !== undefined;
}
