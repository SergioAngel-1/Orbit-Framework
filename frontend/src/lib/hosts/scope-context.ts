import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { hostMapFromEnv } from "./map";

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
  /** Contexto de servidor a servidor (webhooks): sin ámbito ni aislamiento, lo ve todo. */
  unscoped?: boolean;
  /** JWT del cliente para las lecturas del catálogo en una tienda con acceso. */
  authToken?: string | null;
  /** Id del cliente de la sesión en una tienda con acceso (lecturas de `wc/v3` con claves). */
  accessUserId?: number | null;
}

const storage = new AsyncLocalStorage<ScopeStore>();

/** Ejecuta `fn` con `scope` como ámbito de la petición (`null` = principal). */
export function runWithScope<T>(
  scope: string | null,
  fn: () => T,
  options: { authToken?: string | null; accessUserId?: number | null } = {},
): T {
  return storage.run(
    {
      scope,
      authToken: options.authToken ?? null,
      accessUserId: options.accessUserId ?? null,
    },
    fn,
  );
}

/**
 * Ejecuta `fn` SIN ámbito ni aislamiento: para las rutas de servidor a servidor (webhooks de
 * pago, por ejemplo) que tienen que leer cualquier pedido. Con tiendas por host, las lecturas de
 * pedidos y clientes se aíslan por defecto con el ámbito del `Host` (`lib/woocommerce/client.ts`).
 */
export function runUnscoped<T>(fn: () => T): T {
  return storage.run({ scope: null, unscoped: true }, fn);
}

/**
 * JWT del cliente fijado con `runWithScope(…, { authToken })` (tiendas con acceso por
 * concesión): las lecturas de catálogo lo mandan para que WordPress decida qué ve ese
 * cliente, y no se cachean entre clientes.
 */
export function currentScopeAuthToken(): string | null {
  return storage.getStore()?.authToken ?? null;
}

/** Ámbito de la petición en curso; `null` = principal. */
export function currentScope(): string | null {
  return storage.getStore()?.scope ?? null;
}

/** Cabecera con la que el BFF le dice a WordPress el ámbito. */
export const SCOPE_HEADER = "X-HWE-Scope";

/**
 * Cabecera con la que el BFF pide a WordPress AISLAR los datos de compra por ámbito
 * (pedidos de la cuenta). Va solo en las peticiones de un cliente (Route Handlers con
 * `withHostScope`, páginas con `runWithScope`) y solo con tiendas por host; los webhooks
 * y las tareas de servidor no la mandan y ven todos los pedidos.
 */
export const SCOPE_ISOLATION_HEADER = "X-HWE-Scope-Isolation";

/**
 * Cabecera con el id del cliente de la sesión en una tienda con acceso. Las lecturas de `wc/v3`
 * van con las claves de Woo, que WordPress evalúa como anónimas; con esta cabecera (que solo cree
 * junto al secreto interno) evalúa el acceso de ese cliente (lista de deseos, «volver a pedir»).
 */
export const ACCESS_USER_HEADER = "X-HWE-Access-User";

/** Cabeceras de ámbito para una llamada a WordPress (vacías sin tiendas por host). */
export function scopeHeaders(
  scope: string | null = currentScope(),
): Record<string, string> {
  const headers: Record<string, string> = scope ? { [SCOPE_HEADER]: scope } : {};
  const store = storage.getStore();
  if (store && !store.unscoped && hostMapFromEnv().enabled) {
    headers[SCOPE_ISOLATION_HEADER] = "1";
  }
  if (store?.accessUserId && store.accessUserId > 0) {
    headers[ACCESS_USER_HEADER] = String(store.accessUserId);
  }
  return headers;
}

/**
 * Clave de un meta del cliente por ámbito (favoritos, libreta de direcciones): la de
 * siempre en el principal y `<clave>__<ámbito>` en una tienda.
 */
export function scopedMetaKey(
  key: string,
  scope: string | null = currentScope(),
): string {
  return scope ? `${key}__${scope}` : key;
}

/** ¿Se fijó un ámbito para esta ejecución (`runWithScope`)? */
export function hasScopeContext(): boolean {
  return storage.getStore() !== undefined;
}
