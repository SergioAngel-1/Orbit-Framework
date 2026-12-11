import "server-only";
import { resolveHost, type HostResolution } from "./map";
import { runWithScope } from "./scope-context";
import { runInStore, storeRequiresAccess } from "./scope-session";

// ============================================================================
//  Ámbito de un Route Handler, derivado del `Host`.
//
//  `withHostScope(handler)` envuelve un handler del BFF: resuelve el host de la
//  petición y ejecuta el handler dentro de `runWithScope`, de modo que toda
//  llamada a WordPress lleve el ámbito correcto. NO lee ninguna cabecera de ámbito
//  de la petición: el `Host` lo fija Caddy y una ruta con punto (`/x/12.0`), que
//  no pasa por el proxy, no puede cambiarlo.
//
//  Un host desconocido (con el mapa encendido) se trata como el ámbito PRINCIPAL:
//  no ve nada que el principal no vea. El proxy ya responde 404 a esos hosts en
//  todo lo que atraviesa; esto cubre las rutas con punto.
// ============================================================================

/** Resolución del host de una petición. */
export function hostOfRequest(request: Request): HostResolution {
  return resolveHost(request.headers.get("host"));
}

/** Ámbito de una petición (`null` = principal o host desconocido). */
export function scopeOfRequest(request: Request): string | null {
  const resolution = hostOfRequest(request);
  return resolution.known ? resolution.scope : null;
}

/**
 * Envuelve un Route Handler para que se ejecute con el ámbito de su `Host`. Next pasa
 * siempre la petición como primer argumento, también a los handlers que no la declaran.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- firma genérica de handler
export function withHostScope<H extends (...args: any[]) => unknown>(handler: H): H {
  const wrapped = (...args: unknown[]) => {
    const request = args[0];
    const scope = request instanceof Request ? scopeOfRequest(request) : null;
    // En una tienda con acceso, el catálogo se lee con el JWT del cliente (búsqueda, listados),
    // como en sus páginas (`runInStore`); en el resto no se consulta la sesión.
    if (storeRequiresAccess(scope))
      return runInStore(scope, async () => handler(...args));
    return runWithScope(scope, () => handler(...args));
  };
  return wrapped as H;
}
