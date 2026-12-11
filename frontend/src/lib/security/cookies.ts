import "server-only";
import {
  cookieOptionsFor,
  staleSessionCookies,
  type CookieHostClass,
  type CookieKind,
  type CookieOptions,
} from "./cookie-policy";
import { currentCookieHostClass } from "@/lib/hosts/cookie-host";
import type { NextResponse } from "next/server";
import { AUTH_COOKIE, REFRESH_COOKIE } from "@/lib/auth/constants";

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
  // `expires` además de `maxAge: 0`: Next descarta `Max-Age=0` al volver a parsear las cookies
  // de una respuesta (fusión con `cookies()`), y sin caducidad quedaría una cookie vacía.
  return {
    ...cookieOptionsFor(kind, hostClass()),
    path,
    maxAge: 0,
    expires: new Date(0),
  };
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
 * Migración a la sesión compartida: expira en `response` las cookies de sesión obsoletas en
 * este host (con la sesión compartida encendida, las de siempre, solo del host). Tienen OTRO
 * nombre que las vigentes (`sessionCookieName`), así que conviven en la misma respuesta con las
 * que deja `cookies().set` (Next guarda una cookie por nombre). Sin sesión compartida, nada.
 */
export function expireStaleSessionCookies<R extends NextResponse>(response: R): R {
  for (const { name, options } of staleSessionCookies(
    [AUTH_COOKIE, REFRESH_COOKIE],
    hostClass(),
  )) {
    response.cookies.set(name, "", options);
  }
  return response;
}
