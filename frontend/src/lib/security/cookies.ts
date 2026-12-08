import "server-only";
import {
  cookieOptionsFor,
  expireAllSessionVariantHeaders,
  staleSessionVariantHeaders,
  type CookieHostClass,
  type CookieKind,
  type CookieOptions,
} from "./cookie-policy";
import { currentCookieHostClass } from "@/lib/hosts/cookie-host";

// ============================================================================
//  Opciones centralizadas para las cookies de la aplicación.
//
//  Punto único de verdad para los flags de seguridad de cookies del BFF. La
//  base (`secure`, `sameSite`, `path`, `httpOnly` y `COOKIE_DOMAIN`) vive en
//  `cookie-policy.ts`, que también usa `proxy.ts` en edge; aquí solo se ajusta
//  lo propio de cada cookie. Mantenerlo así evita repetir (y olvidar) flags
//  como `secure` en cada sitio.
// ============================================================================

export type { CookieOptions } from "./cookie-policy";

/** Clase del host de la petición (tiendas por host; `main` sin mapa ni ámbito). */
function hostClass(): CookieHostClass {
  return currentCookieHostClass();
}

/**
 * Cookie de SESIÓN httpOnly (el JWT de acceso). Con tiendas por host y `COOKIE_DOMAIN`, es
 * la única (con el refresco) que se comparte por el dominio padre; nunca en un host cerrado.
 *
 * @param maxAgeSeconds Vida de la cookie en segundos.
 */
export function sessionCookieOptions(maxAgeSeconds: number): CookieOptions {
  return { ...cookieOptionsFor("session", hostClass()), maxAge: maxAgeSeconds };
}

/**
 * Cookie del refresh token. `httpOnly` (inaccesible desde JS) y disponible en todo el
 * sitio (`path: "/"`) para que el proxy pueda auto-refrescar el JWT de acceso en
 * cualquier ruta. `SameSite=Lax` evita su envío en peticiones cross-site de terceros.
 *
 * @param maxAgeSeconds Vida de la cookie en segundos.
 */
export function refreshCookieOptions(maxAgeSeconds: number): CookieOptions {
  return { ...cookieOptionsFor("session", hostClass()), maxAge: maxAgeSeconds };
}

/**
 * Cookie del DISPOSITIVO en este host (carrito, pedido de invitado…): con tiendas por
 * host nunca lleva dominio; sin mapa, la política de siempre.
 *
 * @param maxAgeSeconds Vida de la cookie en segundos.
 */
export function deviceCookieOptions(maxAgeSeconds: number): CookieOptions {
  return { ...cookieOptionsFor("device", hostClass()), maxAge: maxAgeSeconds };
}

/**
 * Cookie del token CSRF. A diferencia de las de sesión, NO es httpOnly: el cliente
 * necesita leerla para reenviarla en la cabecera `X-CSRF-Token` (patrón double-submit
 * cookie). Es del dispositivo en este host.
 *
 * @param maxAgeSeconds Vida de la cookie en segundos.
 */
export function csrfCookieOptions(maxAgeSeconds: number): CookieOptions {
  return {
    ...cookieOptionsFor("device", hostClass()),
    httpOnly: false,
    maxAge: maxAgeSeconds,
  };
}

/**
 * Opciones para BORRAR una cookie (maxAge 0), con la política de su tipo: un borrado sin
 * el dominio con el que se dejó no la alcanza.
 */
export function expiredCookieOptions(
  path = "/",
  kind: CookieKind = "device",
): CookieOptions {
  return { ...cookieOptionsFor(kind, hostClass()), path, maxAge: 0 };
}

/**
 * Cookie httpOnly con el COMPROBANTE del registro de consentimientos del
 * dispositivo (`hwe_consent`). `SameSite=Lax` basta: solo la lee el BFF, en las
 * peticiones del propio sitio.
 */
export function consentReceiptCookieOptions(maxAgeSeconds: number): CookieOptions {
  return { ...cookieOptionsFor("device", hostClass()), maxAge: maxAgeSeconds };
}

/**
 * Migración a la sesión compartida («borrado doble»): añade a `response` las cabeceras
 * que expiran la variante de las cookies de sesión que no se usa en este host (`set`,
 * tras dejar la sesión) o las dos variantes (`clear`, al cerrarla). Sin mapa de hosts o
 * sin `COOKIE_DOMAIN`, no añade nada.
 */
export function appendSessionMigration<R extends Response>(
  response: R,
  names: readonly string[],
  mode: "set" | "clear",
): R {
  const lines =
    mode === "set"
      ? staleSessionVariantHeaders(names, hostClass())
      : expireAllSessionVariantHeaders(names);
  for (const line of lines) response.headers.append("Set-Cookie", line);
  return response;
}
