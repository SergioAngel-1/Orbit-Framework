import "server-only";
import type { CookieHostClass } from "@/lib/security/cookie-policy";
import { hostMapFromEnv, resolveHost, scopeSettings } from "./map";
import { currentScope, hasScopeContext } from "./scope-context";

// ============================================================================
//  Clase del host de la petición, para las cookies (tiendas por host).
//
//  En un Route Handler envuelto con `withHostScope`, sale del ámbito ya resuelto
//  (síncrono). Para LEER la sesión desde una página (que no fija ámbito) se usa
//  `requestCookieHostClass()`, que mira el `Host` con `headers()`: quien lee la
//  sesión ya lee cookies, así que la página ya era dinámica. Sin mapa de hosts,
//  siempre `main` y no se toca `headers()`.
// ============================================================================

function classOfScope(scope: string | null): CookieHostClass {
  if (!scope) return "main";
  return scopeSettings(scope)?.class ?? "main";
}

/** Clase del host según el ámbito fijado (síncrono; `main` sin ámbito). */
export function currentCookieHostClass(): CookieHostClass {
  return classOfScope(currentScope());
}

/** Clase del host de la petición, también fuera de un Route Handler. */
export async function requestCookieHostClass(): Promise<CookieHostClass> {
  if (!hostMapFromEnv().enabled) return "main";
  if (hasScopeContext()) return currentCookieHostClass();
  try {
    const { headers } = await import("next/headers");
    const resolution = resolveHost((await headers()).get("host"));
    if (!resolution.known || resolution.scope === null || !("settings" in resolution)) {
      return "main";
    }
    return resolution.settings.class;
  } catch {
    return "main";
  }
}

/**
 * Nombre de una cookie del DISPOSITIVO (carrito, CSRF, consentimiento, pedido de invitado) en
 * el host de la petición: `__Host-<base>` en un host cerrado (producción), `<base>` en el resto.
 */
export async function requestDeviceCookieName(base: string): Promise<string> {
  const { deviceCookieName } = await import("@/lib/security/cookie-policy");
  return deviceCookieName(base, await requestCookieHostClass());
}
