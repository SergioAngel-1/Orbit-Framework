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
  /** Fecha de caducidad; al expirar, la época (ver `expiredCookieOptions`). */
  expires?: Date;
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

/** Sufijo del nombre de las cookies de sesión COMPARTIDAS por el dominio padre. */
export const SHARED_SESSION_SUFFIX = "_sh";

/**
 * Nombre de una cookie de SESIÓN en esta clase de host. Cada modo tiene su nombre, para que
 * dos variantes nunca convivan con el mismo (el navegador mandaría las dos y el servidor no
 * sabría cuál vale; y Next guarda una sola cookie por nombre en cada respuesta):
 *   - host cerrado (en producción): `__Host-<base>` (solo del host y segura);
 *   - sesión compartida por `COOKIE_DOMAIN`: `<base>_sh`;
 *   - por host, o sin tiendas por host: `<base>`, como siempre.
 */
export function sessionCookieName(
  base: string,
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): string {
  if (!hostMapOn(env)) return base;
  if (hostClass === "closed") {
    return env.NODE_ENV === "production" ? `__Host-${base}` : base;
  }
  return sessionSharedOn(hostClass, env) ? `${base}${SHARED_SESSION_SUFFIX}` : base;
}

/**
 * Nombre de una cookie del DISPOSITIVO (carrito, CSRF, consentimiento, pedido de invitado): en
 * un host cerrado y en producción, `__Host-<base>`; en el resto, el de siempre.
 */
export function deviceCookieName(
  base: string,
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): string {
  return hostMapOn(env) && hostClass === "closed" && env.NODE_ENV === "production"
    ? `__Host-${base}`
    : base;
}

/**
 * Migración a la sesión compartida: con ella encendida, la cookie de sesión de siempre
 * (`<base>`, solo del host) queda obsoleta. Devuelve las que hay que expirar en este host, con
 * NOMBRE DISTINTO del vigente, así que caben en la misma respuesta. Sin sesión compartida, nada.
 */
export function staleSessionCookies(
  bases: readonly string[],
  hostClass: CookieHostClass,
  env: Record<string, string | undefined> = process.env,
): { name: string; options: CookieOptions }[] {
  if (!sessionSharedOn(hostClass, env)) return [];
  const options: CookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    // Next vuelve a parsear las cookies de una respuesta al fusionarlas con las de `cookies()`
    // y descarta `Max-Age=0` (valor falso): la fecha pasada es la que caduca la cookie.
    expires: new Date(0),
  };
  return bases.map((name) => ({ name, options }));
}
