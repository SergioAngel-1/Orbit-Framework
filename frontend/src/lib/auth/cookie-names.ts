import "server-only";
import { sessionCookieName } from "@/lib/security/cookie-policy";
import {
  currentCookieHostClass,
  requestCookieHostClass,
} from "@/lib/hosts/cookie-host";
import { AUTH_COOKIE, REFRESH_COOKIE } from "./constants";

// ============================================================================
//  Nombres de las cookies de sesión en el host de la petición.
//
//  En un host CERRADO (tiendas por host) llevan el prefijo `__Host-`, para que una
//  sesión compartida del dominio padre (que el navegador también envía allí) no se
//  confunda con la suya. En el resto, `AUTH_COOKIE` y `REFRESH_COOKIE` de siempre.
//  Las variantes síncronas valen dentro de un Route Handler con `withHostScope`.
// ============================================================================

/** Nombre de la cookie de acceso (Route Handler con ámbito). */
export function authCookieName(): string {
  return sessionCookieName(AUTH_COOKIE, currentCookieHostClass());
}

/** Nombre de la cookie de refresco (Route Handler con ámbito). */
export function refreshCookieName(): string {
  return sessionCookieName(REFRESH_COOKIE, currentCookieHostClass());
}

/** Nombre de la cookie de acceso desde cualquier contexto de servidor (lee el `Host`). */
export async function requestAuthCookieName(): Promise<string> {
  return sessionCookieName(AUTH_COOKIE, await requestCookieHostClass());
}

/** Acceso y refresco, para la migración a la sesión compartida (`appendSessionMigration`). */
export function sessionCookieNames(): string[] {
  return [authCookieName(), refreshCookieName()];
}
