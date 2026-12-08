import { instanceRegistry } from "@/instance/registry";
import type { HostClass } from "./map";

// ============================================================================
//  Rutas de un host de tienda.
//
//  Un host de tienda solo sirve una LISTA BLANCA de rutas; el resto responde 404.
//  Las páginas se reescriben a un árbol interno HERMANO de `app/[locale]/`, con su
//  propio layout raíz (no hereda la cabecera, el menú, la analítica ni el JSON-LD del
//  sitio principal, y su layout conoce el ámbito y su clase por parámetros):
//
//    https://norte.tienda.example/products/vela
//      → /<HOST_SCOPE_SEGMENT>/es/norte/products/vela   (app/hwe-scope/[locale]/[scope]/…)
//
//  Ese árbol es de la INSTANCIA (`app/hwe-scope/**`, `tools/boundaries.json`); el
//  núcleo solo fija el nombre del segmento y el identificador de ámbito, reescribe
//  hacia él y responde 404 a quien lo pida directamente (desde el host principal o
//  desde otra tienda): una tienda solo se ve por su host.
//
//  Las listas son DATOS: la instancia las sustituye en `InstanceRegistry.hosts`.
//  Módulo puro (lo usa el proxy en edge).
// ============================================================================

/** Segmento interno de `app/` donde la instancia monta las tiendas (`app/hwe-scope/[locale]/[scope]`). */
export const HOST_SCOPE_SEGMENT = "hwe-scope";

/** Páginas que sirve un host de tienda por defecto (ruta INTERNA, sin idioma). */
export const DEFAULT_STORE_PAGES: readonly string[] = [
  "/",
  "/products",
  "/categories",
  "/search",
  "/cart",
  "/checkout",
  "/account",
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/access",
];

/**
 * Rutas del BFF que atiende un host de tienda por defecto. Fuera quedan, entre otras,
 * `/api/instance/*` (la instancia las abre una a una), los programas de fidelización
 * y el blog. Los webhooks y la revalidación no dependen del host (ver `isHostExempt`).
 */
export const DEFAULT_STORE_API: readonly string[] = [
  "/api/access",
  "/api/auth/",
  "/api/csrf",
  "/api/store/",
  "/api/payments/",
  "/api/shipping/",
  "/api/coupons/",
  "/api/consent",
  "/api/media/",
  "/api/memberships/",
  "/api/og",
  "/api/icon",
];

/** Un host cerrado no publica tarjetas ni iconos con la marca del sitio principal. */
const CLOSED_API_DENY: readonly string[] = ["/api/og", "/api/icon"];

/** Rutas que no dependen del host: las llaman servidores (firma) o las sondas. */
const HOST_EXEMPT: readonly string[] = ["/api/health"];

/** ¿`path` cae bajo `prefix`? `/` solo casa consigo misma; el resto, por tramo. */
export function pathMatches(path: string, prefix: string): boolean {
  if (prefix === "/") return path === "/" || path === "";
  const clean = prefix.replace(/\/$/, "");
  if (prefix.endsWith("/") && path.startsWith(prefix)) return true;
  return path === clean || path.startsWith(`${clean}/`);
}

/** ¿La ruta del BFF se atiende sin mirar el host? (sondas de salud). */
export function isHostExempt(pathname: string): boolean {
  return HOST_EXEMPT.some((prefix) => pathMatches(pathname, prefix));
}

function lists(hostClass: HostClass): {
  pages: readonly string[];
  api: readonly string[];
} {
  const declared = instanceRegistry.hosts?.[hostClass];
  return {
    pages: declared?.pages ?? DEFAULT_STORE_PAGES,
    api: declared?.api ?? DEFAULT_STORE_API,
  };
}

/** ¿Sirve un host de esta clase la página (ruta interna, sin idioma)? */
export function storePageAllowed(hostClass: HostClass, internalPath: string): boolean {
  return lists(hostClass).pages.some((prefix) => pathMatches(internalPath, prefix));
}

/** ¿Atiende un host de esta clase la ruta del BFF? */
export function storeApiAllowed(hostClass: HostClass, pathname: string): boolean {
  if (
    hostClass === "closed" &&
    CLOSED_API_DENY.some((deny) => pathMatches(pathname, deny))
  ) {
    return false;
  }
  return lists(hostClass).api.some((prefix) => pathMatches(pathname, prefix));
}

/** ¿La ruta (sin idioma) entra en el árbol interno de las tiendas? */
export function isScopeTreePath(pathWithoutLocale: string): boolean {
  return pathMatches(pathWithoutLocale, `/${HOST_SCOPE_SEGMENT}`);
}

/** Ruta interna reescrita de una página de tienda (con idioma). */
export function scopeTreePath(
  locale: string,
  scope: string,
  internalRest: string,
): string {
  const rest = internalRest === "/" ? "" : internalRest;
  return `/${HOST_SCOPE_SEGMENT}/${locale}/${scope}${rest}`;
}
