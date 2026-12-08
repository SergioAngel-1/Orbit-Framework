// ============================================================================
//  Política base de las cookies, apta para EDGE.
//
//  Vive fuera de `lib/security/cookies.ts` porque ese módulo importa
//  `server-only` y `proxy.ts` —que corre en edge— necesita los MISMOS flags para
//  dejar la cookie del código de referido. Así la política se define una sola
//  vez y ninguna cookie se queda sin `secure`, `sameSite` o `httpOnly` porque
//  alguien copió las opciones a mano.
//
//  Sin imports de Next ni de Node: solo se lee el entorno en cada llamada (no al
//  importar) para que el valor dependa del proceso real; en edge Next sustituye
//  `NODE_ENV` al compilar.
// ============================================================================

/** Tipo de las opciones de cookie de `next/headers` y `NextResponse`. */
export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "lax" | "strict" | "none";
  path: string;
  maxAge?: number;
  domain?: string;
}

/**
 * Opciones base: `httpOnly`, `SameSite=Lax`, `path=/` y `Secure` en producción.
 * `SameSite=Lax` es el equilibrio para sesión + navegación normal; las
 * escrituras se protegen además con CSRF.
 *
 * `COOKIE_DOMAIN` (opcional) permite compartir cookies entre subdominios; vacío
 * = host actual.
 */
export function baseCookieOptions(): CookieOptions {
  const domain = process.env.COOKIE_DOMAIN || undefined;
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    ...(domain ? { domain } : {}),
  };
}

// ============================================================================
//  Tiendas por host (`HWE_HOSTS`, `lib/hosts/`).
//
//  Con el mapa encendido, `COOKIE_DOMAIN` deja de aplicarse a todas las cookies:
//    - solo las de SESIÓN (acceso, refresco y su espera) pueden compartirse entre
//      el principal y las tiendas por el dominio padre (sesión compartida, apagada
//      salvo que se defina `COOKIE_DOMAIN`);
//    - carrito, CSRF, consentimiento, referido y pedido de invitado son SIEMPRE del
//      host (una cookie solo del host nunca viaja a otro host);
//    - en un host CERRADO ninguna cookie lleva dominio y las de sesión cambian de
//      nombre (`__Host-…`, que el navegador obliga a ser solo del host y seguras):
//      así una sesión compartida del dominio padre, que el navegador también envía
//      al host cerrado, no se confunde con la suya y no lo autentica.
//  Sin mapa, todo sigue como antes (`baseCookieOptions`).
// ============================================================================

/** Clase del host de la petición, para las cookies. */
export type CookieHostClass = "main" | "store" | "closed";

/** Tipo de cookie: de sesión (compartible) o del dispositivo en ese host. */
export type CookieKind = "session" | "device";

function hostMapOn(env: Record<string, string | undefined>): boolean {
  return (env.HWE_HOSTS ?? "").trim() !== "";
}

/** ¿Se comparte la sesión por el dominio padre en este host? */
export function sessionSharedOn(
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return hostMapOn(env) && hostClass !== "closed" && !!(env.COOKIE_DOMAIN || "").trim();
}

/** Opciones base de una cookie según su tipo y la clase del host. */
export function cookieOptionsFor(
  kind: CookieKind,
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): CookieOptions {
  if (!hostMapOn(env)) return baseCookieOptions();
  const base: CookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  };
  if (kind === "session" && sessionSharedOn(hostClass, env)) {
    return { ...base, domain: (env.COOKIE_DOMAIN as string).trim() };
  }
  return base;
}

/**
 * Nombre de una cookie de SESIÓN en esta clase de host. En un host cerrado y en
 * producción (cookies seguras), con el prefijo `__Host-`; en el resto, el de siempre.
 */
export function sessionCookieName(
  base: string,
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): string {
  return hostMapOn(env) && hostClass === "closed" && env.NODE_ENV === "production"
    ? `__Host-${base}`
    : base;
}

/**
 * Migración a la sesión compartida («borrado doble»). Una cookie de sesión vive con
 * dominio (compartida) o sin él (del host); si conviven las dos con el mismo nombre, el
 * navegador manda ambas y el servidor no sabe cuál vale. Devuelve las cabeceras
 * `Set-Cookie` que expiran la variante que NO se usa en este host (sin dominio si la
 * sesión es compartida; con el dominio de `COOKIE_DOMAIN` si no lo es). Hay que
 * añadirlas con `headers.append` (el almacén de cookies de Next guarda una por nombre).
 * Sin mapa o sin `COOKIE_DOMAIN` no hay nada que migrar: lista vacía.
 */
export function staleSessionVariantHeaders(
  names: readonly string[],
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const domain = (env.COOKIE_DOMAIN || "").trim();
  if (!hostMapOn(env) || !domain || hostClass === "closed") return [];
  const shared = sessionSharedOn(hostClass, env);
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  return names.map(
    (name) =>
      `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure}` +
      (shared ? "" : `; Domain=${domain}`),
  );
}

/** Expira todas las variantes de una cookie de sesión (con y sin dominio). */
export function expireAllSessionVariantHeaders(
  names: readonly string[],
  env: Record<string, string | undefined> = process.env,
): string[] {
  const domain = (env.COOKIE_DOMAIN || "").trim();
  if (!hostMapOn(env) || !domain) return [];
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  const base = `=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure}`;
  return names.flatMap((name) => [
    `${name}${base}`,
    `${name}${base}; Domain=${domain}`,
  ]);
}
