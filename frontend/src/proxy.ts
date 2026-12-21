import createMiddleware from "next-intl/middleware";
import { NextRequest, NextResponse } from "next/server";
import { decodeJwt } from "jose";
import { routing } from "@/i18n/routing";
import {
  AUTH_COOKIE,
  REFRESH_BACKOFF_COOKIE,
  REFRESH_BACKOFF_SECONDS,
  REFRESH_COOKIE,
  TOKEN_EXPIRY_SKEW_SECONDS,
  DEFAULT_AUTH_TOKEN_MAX_AGE,
} from "@/lib/auth/constants";
import { REFRESH_TOKEN_MUTATION } from "@/lib/auth/mutations";
import {
  getOrCreateRequestId,
  REQUEST_ID_HEADER,
} from "@/lib/observability/request-id";
import { isPublicMachineRoute, isSignedRoute } from "@/lib/security/signed-routes";
import {
  hasValidInternalSecret,
  signInternalRequest,
} from "@/lib/security/internal-secret";
import { toInternalPath, toPublicPath } from "@/lib/instance/public-paths";
import {
  buildGoneHtml,
  compileRedirects,
  isLegacyPlatformPath,
  matchRedirect,
  type RedirectMatch,
} from "@/lib/instance/redirects";
import { ENV_NOINDEX_HEADER, indexingBlockedByEnv } from "@/lib/seo/indexing";
import { normalizeReferralCode } from "@/lib/loyalty/referral-code";
import { REF_COOKIE, refCookieOptions } from "@/lib/loyalty/ref-cookie";
import {
  cookieOptionsFor,
  sessionCookieName,
  staleSessionCookies,
  type CookieHostClass,
} from "@/lib/security/cookie-policy";
import { resolveHost, type HostResolution } from "@/lib/hosts/map";
import { CLOSED_ROBOTS_HEADER } from "@/lib/hosts/indexing";
import { closedHostCsp } from "@/lib/hosts/closed-csp";
import {
  allowedOriginFor,
  originMatches,
  originRestricted,
} from "@/lib/security/origin-policy";
import {
  isHostExempt,
  isScopeTreePath,
  scopeTreePath,
  storeApiAllowed,
  storePageAllowed,
} from "@/lib/hosts/routes";

// ============================================================================
//  Proxy compuesto (antes "middleware"; Next 16 renombró el convenio a `proxy`,
//  mismo comportamiento y runtime edge):
//   1. Barrera de Origin para escrituras en /api  (edge-compatible).
//   0. Barra final: `/x/` → 308 a `/x` en UN salto, como hacía Next antes del proxy
//      (`skipTrailingSlashRedirect` en `next.config.mjs`); si `/x` es una URL de legado
//      del registro, la regla se aplica directamente, sin el 308 intermedio.
//   2. Redirecciones 301/302 y rutas retiradas (410) de la instancia
//      (`InstanceRegistry.redirects`).
//   3. next-intl: detección/redirect/rewrite de locale (solo páginas).
//   4. Refresh transparente del JWT: si caducó, lo renueva y lo propaga al
//      navegador y al request en curso (para que el SSR vea el token fresco).
//   5. Captura de `?ref=<código>` en páginas: deja la cookie httpOnly `hwe_ref`
//      sin consultar WordPress ni la config (edge). La URL no cambia.
//   6. Tiendas por host (`HWE_HOSTS`, `lib/hosts/`): con el mapa encendido, un
//      host desconocido responde 404; un host de tienda solo sirve su lista blanca
//      y sus páginas se reescriben al árbol interno de la instancia. Ese árbol
//      responde 404 si se pide directamente, con o sin mapa.
//
//  next-intl NO debe tocar /api ni archivos (sitemap.xml, *.png…): el matcher
//  excluye rutas con punto, y /api se gestiona en su propia rama. Las rutas con
//  extensión de una web anterior en WordPress (`isLegacyPlatformPath`) y las que
//  acaban en barra entran por entradas propias del matcher y salen en la rama 0.
// ============================================================================

const intlMiddleware = createMiddleware(routing);
/** Reglas de `InstanceRegistry.redirects`, compiladas una vez por arranque. */
const INSTANCE_REDIRECTS = compileRedirects();
/** Página de las rutas retiradas (410), compuesta una vez con `goneResponse`. */
const GONE_HTML = buildGoneHtml();
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isExpired(token: string): boolean {
  try {
    const { exp } = decodeJwt(token);
    if (typeof exp !== "number") return true;
    return exp - TOKEN_EXPIRY_SKEW_SECONDS <= Math.floor(Date.now() / 1000);
  } catch {
    return true;
  }
}

/**
 * ¿El refresh token ya caducó por su propio `exp`? Se lee sin verificar la firma:
 * solo decide BORRAR la cookie, y quien falsifique un `exp` pasado solo se cierra
 * su propia sesión. Un token sin `exp` legible no se da por caducado (decide
 * WordPress).
 */
function refreshTokenExpired(token: string): boolean {
  try {
    const { exp } = decodeJwt(token);
    return typeof exp === "number" && exp <= Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

/**
 * Huella del refresh token para la cookie de espera: SHA-256 truncado, en base64url.
 * Liga la espera a ESE token (una sesión nueva trae otro y no espera) sin guardar
 * el token en otra cookie.
 */
async function refreshFingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  let binary = "";
  for (const byte of new Uint8Array(digest).slice(0, 16)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function maxAgeFromToken(token: string): number {
  try {
    const { exp } = decodeJwt(token);
    if (typeof exp === "number") {
      const seconds = exp - Math.floor(Date.now() / 1000);
      if (seconds > 0) return seconds;
    }
  } catch {
    /* noop */
  }
  return DEFAULT_AUTH_TOKEN_MAX_AGE;
}

/**
 * Timeout del refresh, en ms.
 *
 * Sin él esta petición no tenía techo, y está en el camino de TODA petición de
 * página: el JWT de acceso dura ~5 min (`DEFAULT_AUTH_TOKEN_MAX_AGE`), así que
 * cualquier visitante con sesión pasa por aquí varias veces por sesión. Un
 * WordPress que acepta la conexión y no responde —saturado, con una query
 * bloqueada en MySQL— dejaba colgada la navegación entera, en el edge, antes de
 * que ningún Route Handler pudiera degradar nada.
 *
 * Más corto que el timeout del cliente GraphQL a propósito: esto no es una
 * consulta de datos que alguien esté esperando ver, es un trámite de sesión con
 * degradado limpio. Si no responde a tiempo se sigue sin token renovado —el
 * visitante se ve como anónimo en esa respuesta y la siguiente lo reintenta,
 * porque la cookie de refresco sobrevive—, que es infinitamente preferible a
 * una página que no carga. Un rechazo de WordPress (ver `isDefinitiveRejection`)
 * tampoco la borra: deja una espera corta (ver `resolveSession`).
 */
const REFRESH_TIMEOUT_MS = 3_000;

/**
 * Refresh en vuelo, por refresh token. El mapa vive por isolate (el proxy corre
 * en edge): basta para que varias peticiones simultáneas del mismo navegador
 * —varias tarjetas, un prefetch, el RSC y el documento— compartan UNA llamada a
 * WPGraphQL en vez de una cada una. El token es la clave y no se registra nunca:
 * ni en logs ni en eventos; el mapa se borra al resolverse la promesa, también
 * cuando falla o expira.
 */
const refreshInFlight = new Map<string, Promise<RefreshOutcome>>();

/**
 * Resultado del refresh. `token: null` con `rejected: true` es un rechazo de
 * WordPress con forma de rechazo: el proxy deja de preguntar durante un rato
 * (cookie de espera). Con `rejected: false` (timeout, red, 5xx…) no se sabe nada
 * del token y el siguiente request reintenta.
 */
type RefreshOutcome =
  { token: string; rejected: false } | { token: null; rejected: boolean };

function refreshAuthTokenOnce(refreshToken: string): Promise<RefreshOutcome> {
  const pending = refreshInFlight.get(refreshToken);
  if (pending) return pending;

  const tracked = refreshAuthToken(refreshToken).finally(() => {
    // Solo se borra si sigue siendo esta misma promesa: si ya se sustituyó (no
    // debería, pero el borrado nunca debe pisar un refresh más nuevo), se deja.
    if (refreshInFlight.get(refreshToken) === tracked) {
      refreshInFlight.delete(refreshToken);
    }
  });
  refreshInFlight.set(refreshToken, tracked);
  return tracked;
}

/**
 * Evento estructurado desde el edge. Aquí no hay pino (es de Node), pero un fallo
 * que se traga debe dejar rastro: una línea JSON por stdout, con la misma forma
 * (`event`, `service`) que el resto de logs.
 */
function logEdgeWarning(event: string, fields: Record<string, unknown>): void {
  console.warn(
    JSON.stringify({ level: "warn", service: "hwe-frontend", event, ...fields }),
  );
}

/**
 * ¿WordPress rechazó el refresh token?
 *
 * Solo si el resolver de `refreshJwtAuthToken` corrió y dijo que no: cuerpo
 * GraphQL con `data.refreshJwtAuthToken` a null y algún error. Así responde
 * WPGraphQL JWT Auth a un token mal formado o caducado (HTTP 200) y a uno de otro
 * emisor o con el secreto del usuario revocado (401/403). No cuenta un 5xx, un
 * 429, un cuerpo sin `data` (p. ej. el 404 de `hwe-bff-only` cuando falta el
 * secreto interno: es configuración, no el token) ni el «Internal server error»
 * con el que graphql-php enmascara un fallo interno del resolver.
 *
 * OJO: no es una prueba de que el token esté muerto. La MISMA respuesta sale si a
 * WordPress le falta `GRAPHQL_JWT_AUTH_SECRET_KEY` (403) o si no puede leer el
 * secreto del usuario (`hwe-auth/Session.php`, también por un fallo de BD). Por
 * eso un rechazo no borra el refresh token: solo frena los reintentos.
 */
function isDefinitiveRejection(status: number, body: unknown): boolean {
  if (status !== 200 && status !== 401 && status !== 403) return false;
  if (typeof body !== "object" || body === null) return false;
  const { data, errors } = body as { data?: unknown; errors?: unknown };
  if (typeof data !== "object" || data === null) return false;
  if (!("refreshJwtAuthToken" in data)) return false;
  if ((data as { refreshJwtAuthToken: unknown }).refreshJwtAuthToken !== null)
    return false;
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return !errors.some(
    (error) =>
      typeof error === "object" &&
      error !== null &&
      (error as { message?: unknown }).message === "Internal server error",
  );
}

const NOT_REFRESHED: RefreshOutcome = { token: null, rejected: false };

async function refreshAuthToken(refreshToken: string): Promise<RefreshOutcome> {
  const endpoint =
    process.env.WORDPRESS_INTERNAL_API_URL ?? "http://localhost:8080/graphql";
  try {
    const body = JSON.stringify({
      query: REFRESH_TOKEN_MUTATION,
      variables: { refreshToken },
    });
    const res = await fetch(endpoint, {
      method: "POST",
      // `hwe-bff-only` solo deja pasar a GraphQL a quien llegue firmado por el BFF.
      headers: {
        "Content-Type": "application/json",
        ...signInternalRequest({ method: "POST", url: endpoint, body }),
      },
      body,
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    // El cuerpo se lee también con 401/403: es ahí donde WordPress dice que el
    // token está revocado. Un cuerpo ilegible no prueba nada sobre el token.
    const json = (await res.json().catch(() => null)) as {
      data?: { refreshJwtAuthToken?: { authToken?: string } | null };
    } | null;
    if (res.ok) {
      const token = json?.data?.refreshJwtAuthToken?.authToken;
      if (typeof token === "string" && token.length > 0) {
        return { token, rejected: false };
      }
    }
    if (isDefinitiveRejection(res.status, json)) {
      logEdgeWarning("proxy.refresh_rejected", { status: res.status });
      return { token: null, rejected: true };
    }
    logEdgeWarning("proxy.refresh_failed", {
      reason: res.ok ? "respuesta sin authToken" : `HTTP ${res.status}`,
    });
    return NOT_REFRESHED;
  } catch (error) {
    logEdgeWarning("proxy.refresh_failed", {
      reason: error instanceof Error ? `${error.name}: ${error.message}` : "error",
    });
    return NOT_REFRESHED;
  }
}

/** Lo que la respuesta tiene que hacer con las cookies de sesión. */
interface SessionCookieOps {
  /** Token de acceso nuevo. */
  setAuth?: string;
  /** Retirar el acceso: `delete` (como siempre) o `expire` (con la política del BFF). */
  clearAuth?: "delete" | "expire";
  /** Borrar el refresh token (solo si caducó por su propio `exp`). */
  expireRefresh?: boolean;
  /** Dejar la espera con esta huella. */
  setBackoff?: string;
  /** Retirar una espera que ya no aplica. */
  expireBackoff?: boolean;
}

/**
 * Decide el refresh de esta petición. Sin refresh token o con el acceso vigente no
 * hace nada. Si no:
 *  - refresh token caducado por su `exp`: se borran las dos cookies, sin WordPress;
 *  - espera vigente de ESE refresh token: no se pregunta (visitante anónimo);
 *  - si no, se pide a WordPress. Bien: acceso nuevo y fuera la espera. Rechazo:
 *    espera de `REFRESH_BACKOFF_SECONDS` y el refresh token SE QUEDA (el rechazo
 *    puede ser de configuración o de BD, ver `isDefinitiveRejection`). Fallo
 *    transitorio: el siguiente request reintenta, como siempre.
 */
/** Nombres de las cookies de sesión en esta clase de host (`__Host-…` en uno cerrado). */
interface SessionNames {
  auth: string;
  refresh: string;
  backoff: string;
  hostClass: CookieHostClass;
}

function sessionNames(hostClass: CookieHostClass): SessionNames {
  return {
    auth: sessionCookieName(AUTH_COOKIE, hostClass),
    refresh: sessionCookieName(REFRESH_COOKIE, hostClass),
    backoff: sessionCookieName(REFRESH_BACKOFF_COOKIE, hostClass),
    hostClass,
  };
}

async function resolveSession(
  request: NextRequest,
  names: SessionNames,
): Promise<{ newToken: string | null; ops: SessionCookieOps }> {
  const authToken = request.cookies.get(names.auth)?.value;
  const refreshToken = request.cookies.get(names.refresh)?.value;
  if (!refreshToken || (authToken && !isExpired(authToken))) {
    return { newToken: null, ops: {} };
  }
  const backoff = request.cookies.get(names.backoff)?.value;

  if (refreshTokenExpired(refreshToken)) {
    logEdgeWarning("proxy.refresh_expired", {});
    return {
      newToken: null,
      ops: { clearAuth: "expire", expireRefresh: true, expireBackoff: !!backoff },
    };
  }

  // La huella solo se calcula si hay espera: sin ella, el camino hasta el refresh
  // compartido (`refreshAuthTokenOnce`) sigue siendo síncrono y las peticiones
  // simultáneas se deduplican.
  if (backoff && backoff === (await refreshFingerprint(refreshToken))) {
    return { newToken: null, ops: {} };
  }

  const outcome = await refreshAuthTokenOnce(refreshToken);
  if (outcome.token) {
    return {
      newToken: outcome.token,
      ops: { setAuth: outcome.token, expireBackoff: !!backoff },
    };
  }
  if (outcome.rejected) {
    return {
      newToken: null,
      ops: {
        clearAuth: authToken ? "expire" : undefined,
        setBackoff: await refreshFingerprint(refreshToken),
      },
    };
  }
  return { newToken: null, ops: { clearAuth: authToken ? "delete" : undefined } };
}

function applySessionCookies(
  response: NextResponse,
  ops: SessionCookieOps,
  names: SessionNames,
): void {
  const options = cookieOptionsFor("session", names.hostClass);
  if (ops.setAuth) {
    response.cookies.set(names.auth, ops.setAuth, {
      ...options,
      maxAge: maxAgeFromToken(ops.setAuth),
    });
    // Sesión compartida por el dominio padre: la cookie de siempre (solo del host) queda
    // obsoleta. Tiene otro nombre que la vigente, así que se expira sin pisarla.
    for (const { name, options: stale } of staleSessionCookies(
      [AUTH_COOKIE],
      names.hostClass,
    )) {
      response.cookies.set(name, "", stale);
    }
  }
  // Retirar el acceso es expirarlo con la misma política con la que se deja: un
  // borrado sin el dominio de `COOKIE_DOMAIN` no alcanza la cookie del dominio.
  if (ops.clearAuth) expireSessionCookie(response, names.auth, names.hostClass);
  if (ops.expireRefresh) expireSessionCookie(response, names.refresh, names.hostClass);
  if (ops.setBackoff) {
    response.cookies.set(names.backoff, ops.setBackoff, {
      ...options,
      maxAge: REFRESH_BACKOFF_SECONDS,
    });
  } else if (ops.expireBackoff) {
    expireSessionCookie(response, names.backoff, names.hostClass);
  }
}

/**
 * Borra una cookie de sesión con la MISMA política con la que la deja el BFF
 * (`lib/security/cookies.ts`): con `COOKIE_DOMAIN` el borrado necesita ese
 * dominio, o el navegador conserva la cookie original.
 */
function expireSessionCookie(
  response: NextResponse,
  name: string,
  hostClass: CookieHostClass,
): void {
  response.cookies.set(name, "", {
    ...cookieOptionsFor("session", hostClass),
    maxAge: 0,
  });
}

function originBlocked(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;
  if (!pathname.startsWith("/api/")) return false;
  if (!UNSAFE_METHODS.has(request.method)) return false;
  // Webhooks y revalidación: los llama otro servidor (no traen Origin) y se
  // autentican por firma. Lista cerrada; ver lib/security/signed-routes.ts.
  if (isSignedRoute(pathname)) return false;
  // Rutas públicas de máquina de la instancia: sin sesión por contrato (test).
  if (isPublicMachineRoute(pathname)) return false;

  // Sin tiendas por host, `ALLOWED_ORIGIN`; con ellas, el origen del propio host.
  if (!originRestricted()) return false;
  const allowed = allowedOriginFor(request.headers.get("host") ?? request.nextUrl.host);

  const origin = request.headers.get("origin");
  if (origin) return !originMatches(origin, allowed);

  const referer = request.headers.get("referer");
  if (referer) return !originMatches(referer, allowed);
  return true;
}

/** Reconstruye el cookie header del request con el authToken renovado. */
function cookieHeaderWithAuth(
  request: NextRequest,
  token: string,
  authName: string,
): string {
  return request.cookies
    .getAll()
    .filter((c) => c.name !== authName)
    .map((c) => `${c.name}=${c.value}`)
    .concat(`${authName}=${token}`)
    .join("; ");
}

/** 404 sin cuerpo útil y no indexable (host desconocido, ruta fuera de la lista). */
function notFound(requestId: string): NextResponse {
  const res = new NextResponse("Not Found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" },
  });
  res.headers.set(REQUEST_ID_HEADER, requestId);
  return res;
}

/** Respuesta de una regla de legado: 301/302 al destino o 410 con la página mínima. */
function legacyResponse(
  match: RedirectMatch,
  requestUrl: string,
  requestId: string,
): NextResponse {
  const res =
    match.status === 410
      ? new NextResponse(GONE_HTML, {
          status: 410,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Robots-Tag": "noindex",
            "Cache-Control": "public, max-age=3600",
          },
        })
      : NextResponse.redirect(new URL(match.location, requestUrl), match.status);
  res.headers.set(REQUEST_ID_HEADER, requestId);
  return res;
}

/**
 * Cabeceras de un host cerrado en TODA respuesta que pasa por el proxy: nunca indexable
 * y sin `Referer` hacia fuera (un enlace a otro sitio no revela de dónde viene).
 */
function applyClosedHostHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", CLOSED_ROBOTS_HEADER);
  response.headers.set("Referrer-Policy", "no-referrer");
  // Sin ningún origen de analítica: un script de medición no podría ni cargarse.
  response.headers.set("Content-Security-Policy", closedHostCsp());
  return response;
}

/** Rutas del arte de marca que el `matcher` deja entrar solo por las tiendas por host. */
function isBrandAsset(pathname: string): boolean {
  return (
    pathname === "/favicon.ico" ||
    pathname === "/manifest.webmanifest" ||
    /^\/(apple-)?icon(\/|$)/.test(pathname)
  );
}

/** Clase del host de tienda, o `null` en el principal. */
function storeClass(host: HostResolution) {
  return host.scope !== null && "settings" in host ? host.settings.class : null;
}

/** Parte un pathname en su prefijo de idioma y la ruta sin prefijo. */
function splitLocale(pathname: string): {
  prefix: string;
  rest: string;
  locale: string;
} {
  const parts = pathname.split("/");
  const first = parts[1] ?? "";
  if ((routing.locales as readonly string[]).includes(first)) {
    const rest = parts.length > 2 ? `/${parts.slice(2).join("/")}` : "/";
    return { prefix: `/${first}`, rest, locale: first };
  }
  return {
    prefix: "",
    rest: pathname === "" ? "/" : pathname,
    locale: routing.defaultLocale,
  };
}

function isRedirect(response: NextResponse): boolean {
  return response.status >= 300 && response.status < 400;
}

/**
 * Un redirect de next-intl puede llevar en `Location` una ruta INTERNA (si venía de una
 * ruta interna): se publica antes de devolverlo. La consulta se conserva.
 */
function publicizeRedirect(response: NextResponse, baseUrl: string): NextResponse {
  const location = response.headers.get("location");
  if (!location) return response;
  try {
    const url = new URL(location, baseUrl);
    const { prefix, rest, locale } = splitLocale(url.pathname);
    const publicRest = toPublicPath(rest, locale);
    if (publicRest === rest) return response;
    url.pathname = `${prefix}${publicRest}`;
    response.headers.set("location", url.toString());
  } catch {
    /* una Location que no es una URL: se devuelve tal cual */
  }
  return response;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Request-id de correlación: lo reutilizamos del entrante (Caddy lo genera y
  // reenvía) o creamos uno. Se reenvía a los handlers (request) y se devuelve en
  // la respuesta para alinear logs de Caddy, Next y navegador.
  const requestId = getOrCreateRequestId(request.headers);
  const fwd = new Headers(request.headers);
  fwd.set(REQUEST_ID_HEADER, requestId);

  // 0) Tiendas por host. El `Host` lo fija Caddy; sin mapa, `known` es siempre true.
  const host = resolveHost(request.headers.get("host") ?? request.nextUrl.host);

  // 0.b) Barra final y rutas con extensión de una web anterior. Next ya no quita la barra
  //      (`skipTrailingSlashRedirect`): se hace aquí, con el mismo 308 y la misma consulta,
  //      salvo que la ruta sin barra sea una URL de legado del registro, que se resuelve en
  //      el mismo salto. Una ruta con extensión (`/wp-login.php`, `*-sitemap.xml`…) solo
  //      entra por el matcher para eso: sin regla que case, sigue como si no hubiera
  //      pasado por el proxy. Las reglas son del host principal (como en el paso 3).
  const trailingSlash = pathname.length > 1 && pathname.endsWith("/");
  const legacyFile =
    !trailingSlash && pathname.includes(".") && isLegacyPlatformPath(pathname);
  if (trailingSlash || legacyFile) {
    const legacy =
      host.known && storeClass(host) === null && !pathname.startsWith("/api/")
        ? matchRedirect(pathname, request.nextUrl.search, INSTANCE_REDIRECTS)
        : null;
    if (legacy) return legacyResponse(legacy, request.url, requestId);
    if (legacyFile) return NextResponse.next();
    // `URL` y no `nextUrl.clone()`: `NextURL` recuerda la barra de la petición y la repone.
    const url = new URL(request.url);
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    return NextResponse.redirect(url, 308);
  }
  // Rutas que no dependen del host: las firmadas (webhooks, revalidación), la salud y las
  // llamadas internas de WordPress con el secreto interno (p. ej. `/api/consent-stats`), que
  // llegan por la red interna con `Host: frontend:3000`.
  const exempt =
    pathname.startsWith("/api/") &&
    (isSignedRoute(pathname) ||
      isHostExempt(pathname) ||
      hasValidInternalSecret(request));
  if (!host.known && !exempt) return notFound(requestId);
  const hostClass = storeClass(host);

  // Arte de marca (favicon, manifiesto, iconos): lleva la marca del sitio principal. En un
  // host cerrado, 404; en el resto, pasa sin idioma, sesión ni cabeceras propias.
  if (isBrandAsset(pathname)) {
    if (hostClass === "closed") return notFound(requestId);
    return NextResponse.next();
  }
  const names = sessionNames(hostClass ?? "main");

  // 1) Barrera de Origin para escrituras en la API.
  if (originBlocked(request)) {
    const res = NextResponse.json({ error: "Origen no permitido." }, { status: 403 });
    res.headers.set(REQUEST_ID_HEADER, requestId);
    return res;
  }

  // 2) Rutas /api: sin locale. Refresh JWT salvo en /api/auth/*.
  if (pathname.startsWith("/api")) {
    if (hostClass && !exempt && !storeApiAllowed(hostClass, pathname)) {
      return notFound(requestId);
    }
    if (pathname.startsWith("/api/auth/")) {
      const res = NextResponse.next({ request: { headers: fwd } });
      res.headers.set(REQUEST_ID_HEADER, requestId);
      if (hostClass === "closed") applyClosedHostHeaders(res);
      return res;
    }
    const { newToken, ops } = await resolveSession(request, names);
    let res: NextResponse;
    if (newToken) {
      const headers = new Headers(request.headers);
      headers.set("cookie", cookieHeaderWithAuth(request, newToken, names.auth));
      headers.set(REQUEST_ID_HEADER, requestId);
      res = NextResponse.next({ request: { headers } });
    } else {
      res = NextResponse.next({ request: { headers: fwd } });
    }
    applySessionCookies(res, ops, names);
    res.headers.set(REQUEST_ID_HEADER, requestId);
    if (hostClass === "closed") applyClosedHostHeaders(res);
    return res;
  }

  // 3) Redirecciones de la instancia (migración): antes que el idioma y que el
  //    refresh, porque la URL antigua no es una página de este sitio.
  //    Solo en el host principal: son URLs de la web anterior de ese sitio.
  const legacy =
    hostClass === null
      ? matchRedirect(pathname, request.nextUrl.search, INSTANCE_REDIRECTS)
      : null;
  if (legacy) return legacyResponse(legacy, request.url, requestId);

  // 4) Páginas: refresca (reconstruyendo el request) y deja que next-intl
  //    construya la respuesta de locale sobre el request ya actualizado.
  //
  //    Un `?ref=<código>` con formato válido se guarda en una cookie httpOnly
  //    (`InstanceRegistry.referralCookieDays`, 30 días por defecto). Aquí NO se
  //    consulta WordPress ni la config: el proxy corre en edge y la decisión de usarlo
  //    es del registro, que conoce el módulo y sus interruptores. Un formato inválido no toca la cookie que ya hubiera y la
  //    URL se queda como está (sin redirección para limpiar el parámetro).
  //    En un host de tienda no se captura: los programas son del sitio principal.
  const referralCode =
    hostClass === null
      ? normalizeReferralCode(request.nextUrl.searchParams.get("ref"))
      : null;

  let workingRequest = new NextRequest(request.url, { headers: fwd });
  const session = await resolveSession(request, names);
  if (session.newToken) {
    const headers = new Headers(request.headers);
    headers.set("cookie", cookieHeaderWithAuth(request, session.newToken, names.auth));
    headers.set(REQUEST_ID_HEADER, requestId);
    workingRequest = new NextRequest(request.url, { headers });
  }

  // Rutas públicas de la instancia (`InstanceRegistry.publicPaths`): la URL pública sirve
  // la carpeta INTERNA de `app/[locale]/` (rewrite) y la ruta interna antigua redirige 308
  // a la pública, para no dejar dos URLs del mismo contenido. Sin mapa, las dos funciones
  // son la identidad y no se toca nada (comportamiento idéntico al del framework).
  const localePath = splitLocale(request.nextUrl.pathname);
  const internalRest = toInternalPath(localePath.rest, localePath.locale);
  const publicRest = toPublicPath(localePath.rest, localePath.locale);

  // El árbol interno de las tiendas nunca se sirve por su propia URL: una tienda solo
  // se ve por su host (y así el host principal no puede mostrar la de otro).
  if (isScopeTreePath(localePath.rest) || isScopeTreePath(internalRest)) {
    return notFound(requestId);
  }
  // Host de tienda: solo su lista blanca de páginas.
  if (hostClass && !storePageAllowed(hostClass, internalRest)) {
    return notFound(requestId);
  }
  // Destino de la reescritura: el árbol de la tienda, o la carpeta interna de una
  // ruta pública de la instancia (`publicPaths`), o ninguno.
  const rewriteTarget =
    host.scope !== null
      ? scopeTreePath(localePath.locale, host.scope, internalRest)
      : internalRest !== localePath.rest
        ? `/${localePath.locale}${internalRest}`
        : null;

  let response = intlMiddleware(workingRequest);

  if (internalRest === localePath.rest && publicRest !== localePath.rest) {
    // URL interna → 308 a la pública.
    const url = new URL(request.url);
    url.pathname = `${localePath.prefix}${publicRest}`;
    response = NextResponse.redirect(url, 308);
  } else if (rewriteTarget !== null) {
    // URL pública → se renderiza la carpeta interna (rewrite) con el idioma que resolvió
    // next-intl (que ya ha aplicado su detección y sus redirects de prefijo).
    if (!isRedirect(response)) {
      const headers = new Headers(workingRequest.headers);
      const intlLocale = response.headers.get(
        "x-middleware-request-x-next-intl-locale",
      );
      if (intlLocale) headers.set("x-next-intl-locale", intlLocale);
      const url = new URL(workingRequest.url);
      // La carpeta de `app/[locale]/` necesita SIEMPRE el tramo de idioma interno (`/es/...`
      // para el principal), igual que hace next-intl con su propio rewrite.
      url.pathname = rewriteTarget;
      const rewritten = NextResponse.rewrite(url, { request: { headers } });
      for (const cookie of response.cookies.getAll()) rewritten.cookies.set(cookie);
      const alternate = response.headers.get("link");
      if (alternate) rewritten.headers.set("link", alternate);
      response = rewritten;
    } else {
      response = publicizeRedirect(response, request.url);
    }
  }

  applySessionCookies(response, session.ops, names);
  // El último código que llega reemplaza al anterior; si no hay, la cookie que
  // ya tuviera el navegador se queda intacta.
  if (referralCode) response.cookies.set(REF_COOKIE, referralCode, refCookieOptions());
  // Guarda de staging (`HWE_NOINDEX`): también en la cabecera, que un buscador
  // respeta aunque no llegue a leer el `<meta>` (redirecciones, errores).
  if (indexingBlockedByEnv()) response.headers.set("X-Robots-Tag", ENV_NOINDEX_HEADER);
  // Host cerrado (tiendas por host): siempre, con o sin `HWE_NOINDEX`.
  if (hostClass === "closed") applyClosedHostHeaders(response);
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

export const config = {
  // Excluye internos de Next (`_next`), cualquier ruta con punto (sitemap.xml,
  // *.png…) y las dos rutas de metadatos dinámicas que Next sirve sin
  // extensión (`/icon` y `/apple-icon`): next-intl las trataba como páginas y
  // respondía un 404 en HTML en vez de la imagen. Las formas con barra
  // (`icon/`, `apple-icon/`) cubren además `/icon/<id>` y `/apple-icon/<id>`,
  // que sirve `generateImageMetadata`. La exclusión es por ruta completa: una
  // página llamada `/icon-guide` (o `/en/icon/…`) sigue pasando por el proxy.
  // `/monitoring` es el túnel de Sentry: endpoint de máquina, sin idioma, sin
  // sesión ni CSRF (ver `app/monitoring/route.ts`).
  // /api/* sí entra (para la barrera de Origin y el refresh).
  matcher: [
    "/((?!_next|.*\\..*|icon$|icon/|apple-icon$|apple-icon/|monitoring$|monitoring/).*)",
    // Arte de marca del sitio (tiendas por host): entra SOLO para que un host cerrado o
    // desconocido responda 404; en el resto sigue sin tocarse (ver `isBrandAsset`).
    "/favicon.ico",
    "/manifest.webmanifest",
    "/icon",
    "/icon/:path*",
    "/apple-icon",
    "/apple-icon/:path*",
    // Barra final (`/x/`, también con punto): Next ya no la quita antes del proxy
    // (`skipTrailingSlashRedirect`); el paso 0.b responde el mismo 308, o la regla de
    // legado en un solo salto.
    "/:path(.+)/",
    // Rutas con extensión típicas de una web anterior en WordPress: entran SOLO para que
    // una regla del registro (301/302/410) pueda actuar; sin regla, pasan como siempre.
    // Deben coincidir con `isLegacyPlatformPath` (`lib/instance/redirects.ts`).
    "/wp-login.php",
    "/xmlrpc.php",
    "/wp-sitemap.xml",
    "/sitemap_index.xml",
    "/:file([^/]*-sitemap[^/]*\\.xml)",
    "/wp-admin/:path*",
    "/wp-content/:path*",
    "/wp-includes/:path*",
    "/wp-json/:path*",
  ],
};
