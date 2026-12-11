import "server-only";
import { getSession } from "@/lib/auth/session";
import { scopeSettings } from "./map";
import { runWithScope } from "./scope-context";

// ============================================================================
//  Lecturas de una página de tienda con su ámbito (y, si la tienda exige acceso,
//  con la sesión del cliente).
//
//  `runInStore(ámbito, fn)` es lo que usan las vistas de la instancia bajo
//  `app/hwe-scope/[locale]/[scope]/`:
//    - tienda pública: solo fija el ámbito; las lecturas siguen con ISR (el
//      ámbito va en la ruta y en la cabecera, así que su caché es la suya);
//    - tienda con acceso (`"access": true` en `HWE_HOSTS`): lee la sesión (la
//      página pasa a ser dinámica) y manda el JWT del cliente en las lecturas del
//      catálogo, sin caché compartida: WordPress decide qué ve ese cliente.
// ============================================================================

/** ¿Exige la tienda acceso por concesión? */
export function storeRequiresAccess(scope: string | null): boolean {
  return scopeSettings(scope)?.access === true;
}

/** Ejecuta las lecturas de una página de tienda con su ámbito (y la sesión si hace falta). */
export async function runInStore<T>(
  scope: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  if (!storeRequiresAccess(scope)) return runWithScope(scope, fn);
  const session = await getSession();
  return runWithScope(scope, fn, {
    authToken: session?.token ?? null,
    accessUserId: session ? Number(session.userId) || null : null,
  });
}
