// ============================================================================
//  Filtro de privacidad de Sentry (navegador, servidor y edge).
//
//  El objetivo legal es que la monitorización de errores NO necesite consentimiento
//  de cookies: se envía lo mínimo técnico para depurar y nada que identifique a una
//  persona. Ese «nada» se garantiza aquí, no en la configuración del proyecto de
//  Sentry (que cualquiera puede cambiar sin tocar el código):
//
//   · sin `user` (ni id, ni correo, ni IP);
//   · sin cookies ni cabeceras de la petición;
//   · sin query string ni fragmento en NINGUNA URL (las de pedido y pago llevan
//     claves): la del evento, las de las migas, las de las peticiones y las de los
//     marcos de la traza;
//   · correos, teléfonos (7+ dígitos seguidos) y valores tipo token redactados en
//     mensajes, excepciones, migas, etiquetas y datos extra.
//
//  Se aplica en `beforeSend`, `beforeSendTransaction` y `beforeBreadcrumb` de los
//  tres SDK. `sendDefaultPii` va en falso y `tracesSampleRate` en 0 por defecto:
//  esto es monitorización de errores, no analítica.
//
//  Los identificadores de traza (`trace_id`, `span_id`…) no se tocan: son
//  aleatorios, no identifican a nadie, y Sentry descarta el evento si dejan de ser
//  hexadecimales.
// ============================================================================

// El tipo del evento es `ErrorEvent` de `@sentry/core` (el `Event` global sería el del
// DOM, que no es lo que recibe `beforeSend`). `@sentry/nextjs` no reexporta el alias.
import { resolveHost } from "@/lib/hosts/map";
import type {
  Breadcrumb,
  ErrorEvent as SentryEvent,
  TransactionEvent,
} from "@sentry/core";

/** Tope de profundidad al limpiar datos anidados (evita bucles con objetos raros). */
const MAX_DEPTH = 6;
/** Tope de elementos de un array al limpiar. */
const MAX_ITEMS = 100;

/** URL absoluta dentro de un texto. */
const URL_PATTERN = /https?:\/\/[^\s"'<>`]+/gi;
/** Ruta relativa con consulta o fragmento dentro de un texto (`/pedido/1?key=…`). */
const RELATIVE_URL_QUERY_PATTERN = /(^|[\s"'(=:,])(\/[^\s"'<>`?#]*)[?#][^\s"'<>`)]*/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** Siete o más dígitos seguidos: teléfonos, documentos y números largos. */
const DIGITS_PATTERN = /\d{7,}/g;
/**
 * Teléfono con separadores habituales: grupos de 2–4 dígitos separados por
 * espacio, guion o punto, con prefijo de país (`+57`) y prefijo entre paréntesis
 * opcionales: «300 123 4567», «(601) 555-1234», «+57 300-123-4567». Solo se
 * redacta si suma 7 o más dígitos y no es una fecha (`2026-11-23`). No empieza ni
 * acaba pegado a letras o a otro número, así que no toca ids hexadecimales, UUID,
 * versiones (`10.76.2`) ni fechas ISO con hora.
 */
const PHONE_PATTERN =
  /(?<![\w.+-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]\d{2,4}){1,4}(?!\w|[.-]\d)/g;
/** Fecha `aaaa-mm-dd` (o con `/` o `.`): parece un teléfono por los dígitos y no lo es. */
const DATE_LIKE = /^\d{4}([-/.])\d{1,2}\1\d{1,2}$/;
/** Tope de texto al aplanar lo que supera la profundidad máxima. */
const MAX_FLATTENED_CHARS = 2_000;
/** `token=…`, `api_key: …`, `password=…`, `key=…`: el nombre de la clave y su valor. */
const TOKEN_PAIR_PATTERN =
  /\b(token|access_token|refresh_token|id_token|api_?key|key|order_key|secret|password|passwd|pwd|signature|sig|authorization|csrf|otp|recovery_code|session|nonce)\b(\s*[:=]\s*)(?!(?:Bearer|Basic)\s)([^\s&,;?#"'`]{3,})/gi;
/** `Bearer <token>` / `Basic <credenciales>`. */
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
/** JWT (tres segmentos base64url, el primero empieza por `eyJ`). */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
/** Clave de pedido de WooCommerce (`wc_order_…`). */
const WC_ORDER_KEY_PATTERN = /\bwc_order_[A-Za-z0-9]+/g;
/**
 * Cadena opaca larga (24+ caracteres de alfabeto de token, con letras Y dígitos):
 * claves de API, hashes de sesión. Una palabra normal no tiene dígitos; un nombre
 * de función tampoco suele llegar a 24 caracteres mezclados.
 */
const OPAQUE_TOKEN_PATTERN =
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g;

/** Claves cuyo valor es una URL: se conserva la ruta, nunca la consulta. */
const URL_KEYS =
  /^(url|uri|from|to|href|referrer|referer|location|abs_path|filename)$/i;
/** Claves que no se tocan nunca (ids de traza: aleatorios y con formato estricto). */
const UNTOUCHED_KEYS =
  /^(trace_id|span_id|parent_span_id|event_id|sample_rand|replay_id)$/i;

/**
 * Quita query string y fragmento de una URL (absoluta o relativa). Se conserva el
 * esquema, el host y la ruta: es lo que permite ubicar el error sin la clave.
 */
export function stripUrlQueryAndFragment(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/**
 * Redacta datos personales y secretos de un texto libre.
 *
 * 1. Las URLs (absolutas y rutas relativas) pierden consulta y fragmento.
 * 2. Tokens: pares `clave=valor`, `Bearer …`, JWT, claves de pedido y cadenas
 *    opacas largas.
 * 3. Correos y teléfonos se sustituyen por marcadores estables.
 */
export function scrubText(text: string): string {
  if (!text) return text;
  let out = text.replace(URL_PATTERN, (url) => stripUrlQueryAndFragment(url));
  out = out.replace(
    RELATIVE_URL_QUERY_PATTERN,
    (_match, lead: string, path: string) => `${lead}${path}`,
  );
  out = out.replace(
    AUTH_SCHEME_PATTERN,
    (_match, scheme: string) => `${scheme} [redactado]`,
  );
  out = out.replace(
    TOKEN_PAIR_PATTERN,
    (_match, name: string, separator: string) => `${name}${separator}[redactado]`,
  );
  out = out.replace(JWT_PATTERN, "[redactado]");
  out = out.replace(WC_ORDER_KEY_PATTERN, "[redactado]");
  out = out.replace(EMAIL_PATTERN, "[correo]");
  out = out.replace(OPAQUE_TOKEN_PATTERN, "[redactado]");
  out = out.replace(PHONE_PATTERN, (match) =>
    match.replace(/\D/g, "").length >= 7 && !DATE_LIKE.test(match) ? "[numero]" : match,
  );
  out = out.replace(DIGITS_PATTERN, "[numero]");
  return out;
}

/**
 * Lo que supera la profundidad máxima no sale sin limpiar: se aplana a texto
 * (JSON, con tope de longitud y sin ciclos) y se limpia como texto. Si ni eso es
 * posible, se redacta entero.
 */
function flattenAndScrub(value: unknown): unknown {
  if (value === null || typeof value === "boolean" || value === undefined) return value;
  if (typeof value === "string") return scrubText(value);
  if (typeof value === "number") return value;
  try {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(value, (_key, child: unknown) => {
      if (child !== null && typeof child === "object") {
        if (seen.has(child)) return "[ciclo]";
        seen.add(child);
      }
      return child;
    });
    if (typeof text !== "string") return "[redactado]";
    return scrubText(text.slice(0, MAX_FLATTENED_CHARS));
  } catch {
    return "[redactado]";
  }
}

/**
 * Claves cuyo valor numérico es un dato personal (un teléfono o un documento
 * guardado como número). Los demás números (tamaños, marcas de tiempo, contadores)
 * no se tocan: Sentry los valida por tipo y no identifican a nadie.
 */
const PERSONAL_NUMBER_KEYS =
  /(phone|tel[eé]fono|^tel$|celular|m[oó]vil|mobile|whatsapp|documento|document|dni|nit|c[eé]dula|nif|cpf|rut)/i;

/** Un número de 7+ cifras se redacta. */
function scrubNumber(value: number): number | string {
  return Number.isFinite(value) && Math.abs(Math.trunc(value)).toString().length >= 7
    ? "[numero]"
    : value;
}

/** Copia limpia de un valor (nunca muta el original). */
function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return flattenAndScrub(value);
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ITEMS).map((item) => scrubValue(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (UNTOUCHED_KEYS.test(key)) {
        out[key] = child;
      } else if (URL_KEYS.test(key) && typeof child === "string") {
        out[key] = stripUrlQueryAndFragment(child);
      } else if (typeof child === "number" && PERSONAL_NUMBER_KEYS.test(key)) {
        out[key] = scrubNumber(child);
      } else {
        out[key] = scrubValue(child, depth + 1);
      }
    }
    return out;
  }
  return value;
}

type AnyEvent = SentryEvent | TransactionEvent;

/** Limpia la petición HTTP asociada al evento: sin URL con consulta, cookies ni cabeceras. */
function scrubRequest(event: AnyEvent): void {
  const request = event.request;
  if (!request) return;
  if (typeof request.url === "string") {
    request.url = stripUrlQueryAndFragment(request.url);
  }
  delete request.query_string;
  delete request.cookies;
  // Todas las cabeceras fuera: `Cookie`, `Authorization`, `X-Forwarded-For`,
  // `Referer` (lleva la URL completa) y cualquier dato que un proxy añada.
  delete request.headers;
  delete request.env;
  if (request.data !== undefined) {
    request.data = scrubValue(request.data, 1) as typeof request.data;
  }
}

/** Los marcos de la traza pierden la consulta de su fichero (`chunk.js?dpl=…`). */
function scrubFrames(event: AnyEvent): void {
  for (const exception of event.exception?.values ?? []) {
    if (typeof exception.value === "string") {
      exception.value = scrubText(exception.value);
    }
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (typeof frame.filename === "string") {
        frame.filename = stripUrlQueryAndFragment(frame.filename);
      }
      if (typeof frame.abs_path === "string") {
        frame.abs_path = stripUrlQueryAndFragment(frame.abs_path);
      }
      // Las variables locales pueden llevar cualquier cosa (el SDK de Node no las
      // adjunta por defecto, pero una integración podría): fuera.
      delete frame.vars;
    }
  }
}

/** Limpieza común a errores y transacciones. */
/** Marcador que sustituye host y ruta de un host cerrado (tiendas por host). */
export const CLOSED_HOST_URL = "https://closed-host.invalid/";

/**
 * Tiendas por host: un evento de un host CERRADO no lleva ni el host ni la ruta (que
 * nombraría la tienda o sus productos) ni migas de navegación. En el navegador el mapa
 * no existe (es una variable de servidor) y esto no hace nada: allí el SDK ni se carga en
 * un host cerrado (`/monitoring` no da DSN y no reenvía nada).
 */
function eventHost(event: AnyEvent): string | null {
  const url = event.request?.url;
  if (typeof url === "string") {
    try {
      return new URL(url).host;
    } catch {
      /* sigue con `extra.host` */
    }
  }
  const extraHost = (event.extra as Record<string, unknown> | undefined)?.host;
  return typeof extraHost === "string" ? extraHost : null;
}

function redactClosedHost<T extends AnyEvent>(event: T): void {
  const host = eventHost(event);
  if (!host) return;
  const resolution = resolveHost(host);
  if (!resolution.known || resolution.scope === null || !("settings" in resolution))
    return;
  if (resolution.settings.class !== "closed") return;
  event.request = { method: event.request?.method, url: CLOSED_HOST_URL };
  if (event.extra) {
    const extra = event.extra as Record<string, unknown>;
    if ("path" in extra) extra.path = "[closed-host]";
    delete extra.host;
  }
  if (typeof event.transaction === "string") event.transaction = "[closed-host]";
  event.breadcrumbs = [];
  if (event.tags) delete (event.tags as Record<string, unknown>).url;
}

function scrubEvent<T extends AnyEvent>(event: T): T {
  // Sin identidad de usuario: ni id, ni correo, ni IP.
  delete event.user;
  redactClosedHost(event);
  scrubRequest(event);
  scrubFrames(event);

  if (typeof event.message === "string") event.message = scrubText(event.message);
  if (typeof event.transaction === "string") {
    event.transaction = stripUrlQueryAndFragment(event.transaction);
  }
  if (typeof event.logentry?.message === "string") {
    event.logentry.message = scrubText(event.logentry.message);
  }
  if (Array.isArray(event.logentry?.params)) {
    event.logentry.params = scrubValue(event.logentry.params, 1) as unknown[];
  }
  if (event.tags) {
    for (const [key, value] of Object.entries(event.tags)) {
      if (typeof value === "string") event.tags[key] = scrubText(value);
    }
  }
  if (event.extra) {
    event.extra = scrubValue(event.extra, 1) as typeof event.extra;
  }
  if (event.contexts) {
    event.contexts = scrubValue(event.contexts, 1) as typeof event.contexts;
  }
  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs
      .map((breadcrumb) => beforeBreadcrumb(breadcrumb))
      .filter((breadcrumb): breadcrumb is Breadcrumb => breadcrumb !== null);
  }
  return event;
}

/** `beforeSend` compartido por los SDK del navegador, del servidor y del edge. */
export function beforeSend(event: SentryEvent): SentryEvent {
  return scrubEvent(event);
}

/**
 * `beforeSendTransaction`: solo actúa si alguien activa las trazas con su
 * variable. Además de lo común, los spans pierden la consulta de sus URLs.
 */
export function beforeSendTransaction(event: TransactionEvent): TransactionEvent {
  scrubEvent(event);
  for (const span of event.spans ?? []) {
    if (typeof span.description === "string") {
      span.description = scrubText(span.description);
    }
    if (span.data) span.data = scrubValue(span.data, 1) as typeof span.data;
  }
  return event;
}

/**
 * `beforeBreadcrumb`: la misma limpieza sobre la miga, con las URLs de navegación
 * (`from`/`to`) y las peticiones incluidas. Una miga de consola se limpia como texto.
 */
export function beforeBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (typeof breadcrumb.message === "string") {
    breadcrumb.message = scrubText(breadcrumb.message);
  }
  if (breadcrumb.data) {
    breadcrumb.data = scrubValue(breadcrumb.data, 1) as Record<string, unknown>;
  }
  return breadcrumb;
}
