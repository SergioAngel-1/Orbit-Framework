// ============================================================================
//  Firma interna BFF ↔ WordPress.
//
//  El mu-plugin `hwe-bff-only` solo deja pasar a GraphQL, la Store API y
//  `hwe/v1/auth|consent|…` a quien llegue firmado por el BFF (o a WP-CLI), y las rutas
//  del BFF que solo llama WordPress (`/api/consent-stats`, la revalidación) exigen la
//  firma de WordPress. Es una CREDENCIAL, no una suposición sobre la red.
//
//  Antes el secreto (`HWE_REVALIDATION_SECRET`) viajaba en claro en
//  `X-HWE-Internal-Secret`: quien lo viera una vez (un log, un proxy) entraba para
//  siempre. Ahora viaja una firma HMAC-SHA256 con ese secreto como clave sobre el
//  método, la ruta, una marca de tiempo, el SHA-256 del cuerpo y las cabeceras en las
//  que WordPress solo confía si llama el BFF (usuario de acceso y ámbito). Una petición
//  capturada no sirve fuera de ±5 minutos ni con otro cuerpo, otra ruta u otro ámbito;
//  y, si es una escritura, WordPress la acepta una sola vez (cada firma con hora lleva
//  un nonce aleatorio, `X-HWE-Nonce`, para que un reintento firme distinto).
//  Formato y transición: `backend/wp-content/mu-plugins/hwe-bff-secret.php` (es el
//  mismo, byte a byte) y docs/UPGRADE.md §3.25.
//
//  Firma «sin hora»: las LECTURAS que Next guarda en su caché de datos (ISR) se firman
//  sin marca de tiempo, porque las cabeceras forman parte de la clave de esa caché y
//  una marca por petición la anularía (cada render sería un fallo de caché y una
//  entrada nueva en disco). WordPress solo la acepta para lecturas (GET/HEAD, o una
//  consulta GraphQL sin mutaciones) y las rutas que entregan secretos la rechazan.
//  Nunca para una petición que lleve la identidad de un cliente (`X-HWE-Access-User`
//  o un `Authorization: Bearer`): capturada, se podría repetir para siempre y leer
//  sus datos. `signInternalRequest()` la firma con hora aunque se pida sin ella, y
//  WordPress rechaza la combinación.
//
//  Sin `server-only` a propósito: lo usa también el proxy, que no puede importar
//  módulos de servidor. Es seguro: la variable no lleva `NEXT_PUBLIC_`, así que en un
//  bundle de navegador valdría `undefined` y no se firma nada. Aun así NO debe
//  importarse desde un componente de cliente (lo vigila la guarda).
// ============================================================================

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const INTERNAL_SIGNATURE_HEADER = "X-HWE-Internal-Signature";
export const INTERNAL_TIMESTAMP_HEADER = "X-HWE-Timestamp";
export const INTERNAL_CONTENT_HEADER = "X-HWE-Content-SHA256";
/**
 * Valor aleatorio que hace única cada firma con hora (desde la v2.20.1). WordPress acepta
 * cada escritura firmada una sola vez: un reintento legítimo lleva otro nonce.
 */
export const INTERNAL_NONCE_HEADER = "X-HWE-Nonce";
/** Cabecera ANTIGUA con el secreto en claro (transición hasta la v2.21.0). */
export const INTERNAL_SECRET_HEADER = "X-HWE-Internal-Secret";

/** Ventana de validez de la marca de tiempo, en segundos, hacia atrás y hacia delante. */
export const INTERNAL_SIGNATURE_TOLERANCE_SECONDS = 300;

const SCHEME = "HWE-HMAC-SHA256-V1";

/** Cabeceras de confianza que entran en la firma, en este orden (las mismas que en PHP). */
export const SIGNED_TRUST_HEADERS = [
  "x-hwe-access-user",
  "x-hwe-scope",
  "x-hwe-scope-isolation",
] as const;

/** Todas las cabeceras de la firma (incluida la antigua): nadie las fija por su cuenta. */
export const INTERNAL_AUTH_HEADERS = [
  INTERNAL_SIGNATURE_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  INTERNAL_CONTENT_HEADER,
  INTERNAL_NONCE_HEADER,
  INTERNAL_SECRET_HEADER,
].map((name) => name.toLowerCase());

type HeaderBag = HeadersInit | undefined;

/** Cuerpos que se pueden firmar (los que se pueden reproducir byte a byte). */
export type SignableBody = string | Uint8Array | ArrayBuffer | null | undefined;

function secretKey(): string {
  return process.env.HWE_REVALIDATION_SECRET?.trim() ?? "";
}

function bodyBytes(body: SignableBody): Buffer {
  if (body === null || body === undefined) return Buffer.alloc(0);
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

export function sha256Hex(body: SignableBody): string {
  return createHash("sha256").update(bodyBytes(body)).digest("hex");
}

function headerEntries(headers: HeaderBag): Array<[string, string]> {
  if (!headers) return [];
  if (headers instanceof Headers) return Array.from(headers.entries());
  if (Array.isArray(headers)) return headers.map(([key, value]) => [key, value]);
  return Object.entries(headers);
}

/** Valor de una cabecera (sin distinguir mayúsculas) de cualquier forma de `HeadersInit`. */
function headerValue(headers: HeaderBag, name: string): string {
  const wanted = name.toLowerCase();
  const found = headerEntries(headers).find(([key]) => key.toLowerCase() === wanted);
  return found ? String(found[1] ?? "") : "";
}

/**
 * ¿Lleva la petición la identidad de un cliente? (`X-HWE-Access-User`, o un
 * `Authorization: Bearer` con su JWT; las claves de Woo van en `Basic` y no cuentan).
 * Entonces nunca se firma sin hora: una firma sin hora no caduca.
 */
export function carriesUserIdentity(headers: HeaderBag): boolean {
  if (headerValue(headers, "x-hwe-access-user").trim() !== "") return true;
  return /^bearer\s+\S/i.test(headerValue(headers, "authorization").trim());
}

/** Ruta y consulta tal como se piden (lo que WordPress ve en `REQUEST_URI`). */
function requestPath(url: string | URL): string {
  const parsed = typeof url === "string" ? new URL(url) : url;
  return `${parsed.pathname}${parsed.search}`;
}

export function canonicalInternalRequest(parts: {
  method: string;
  path: string;
  timestamp: string | null;
  contentSha: string;
  headers?: HeaderBag;
  /** Solo si viaja `X-HWE-Nonce`: entonces es una línea más del canónico. */
  nonce?: string | null;
}): string {
  return [
    SCHEME,
    parts.method.toUpperCase(),
    parts.path,
    parts.timestamp ?? "-",
    parts.contentSha.toLowerCase(),
    ...SIGNED_TRUST_HEADERS.map(
      (name) => `${name}:${headerValue(parts.headers, name).trim()}`,
    ),
    ...(parts.nonce ? [`x-hwe-nonce:${parts.nonce}`] : []),
  ].join("\n");
}

function hmac(key: string, canonical: string): string {
  return createHmac("sha256", key).update(canonical).digest("hex");
}

/**
 * Cabeceras de firma de una petición interna (BFF → WordPress), o `{}` sin secreto
 * configurado (WordPress la rechazará: el guard de arranque ya exige el secreto en
 * producción). `headers` son las cabeceras FINALES de la petición: de ellas se firman
 * las de confianza (ámbito, usuario de acceso). `timed: false` solo para lecturas que
 * Next guarda en caché (ver la cabecera del archivo); se ignora si la petición lleva la
 * identidad de un cliente (`carriesUserIdentity`).
 */
export function signInternalRequest(request: {
  method?: string;
  url: string | URL;
  body?: SignableBody;
  headers?: HeaderBag;
  timed?: boolean;
  now?: number;
  /** Solo para pruebas (vector fijo); por defecto, 16 bytes aleatorios. */
  nonce?: string;
}): Record<string, string> {
  const key = secretKey();
  if (!key) return {};
  const contentSha = sha256Hex(request.body);
  // Con la identidad de un cliente, siempre con hora (ver la cabecera del archivo).
  const untimed = request.timed === false && !carriesUserIdentity(request.headers);
  const timestamp = untimed
    ? null
    : String(Math.floor((request.now ?? Date.now()) / 1000));
  // Cada firma con hora es única: WordPress acepta cada escritura una sola vez.
  const nonce =
    timestamp === null ? null : (request.nonce ?? randomBytes(16).toString("hex"));
  const signature = hmac(
    key,
    canonicalInternalRequest({
      method: request.method ?? "GET",
      path: requestPath(request.url),
      timestamp,
      contentSha,
      headers: request.headers,
      nonce,
    }),
  );
  return {
    ...(timestamp !== null ? { [INTERNAL_TIMESTAMP_HEADER]: timestamp } : {}),
    [INTERNAL_CONTENT_HEADER]: contentSha,
    ...(nonce !== null ? { [INTERNAL_NONCE_HEADER]: nonce } : {}),
    [INTERNAL_SIGNATURE_HEADER]: `v1=${signature}`,
  };
}

/** Las cabeceras sin ninguna de la firma: el llamador no puede imponer las suyas. */
export function withoutInternalAuth(headers: HeaderBag): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of headerEntries(headers)) {
    if (!INTERNAL_AUTH_HEADERS.includes(name.toLowerCase())) out[name] = value;
  }
  return out;
}

/**
 * ¿Una consulta GraphQL se puede firmar «sin hora»? Solo si no aparece ninguna
 * mutación ni suscripción (la misma regla conservadora que aplica WordPress).
 */
export function isReadOnlyGraphqlDocument(query: string): boolean {
  return !/\b(mutation|subscription)\b/i.test(query);
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * ¿Se aceptan todavía los formatos antiguos (el secreto en claro y la firma de la
 * revalidación sin hora)? Transición hasta la v2.21.0; `HWE_INTERNAL_LEGACY_SECRET=false`
 * los apaga antes.
 */
export function internalLegacyAccepted(): boolean {
  return legacyEnabled();
}

function legacyEnabled(): boolean {
  const flag = process.env.HWE_INTERNAL_LEGACY_SECRET?.trim().toLowerCase();
  return !(flag === "false" || flag === "0" || flag === "off" || flag === "no");
}

let legacyWarnedAt = 0;
/** Aviso (como mucho uno por hora) de que alguien usa todavía un formato antiguo. */
export function warnLegacy(): void {
  const now = Date.now();
  if (now - legacyWarnedAt < 3_600_000) return;
  legacyWarnedAt = now;
  console.warn(
    JSON.stringify({
      level: "warn",
      event: "internal_signature.legacy_secret",
      msg: "Llamada con la cabecera antigua X-HWE-Internal-Secret: se acepta hasta la v2.21.0 (docs/UPGRADE.md §3.25).",
    }),
  );
}

function legacyMatches(request: Request): boolean {
  const expected = secretKey();
  const received = request.headers.get(INTERNAL_SECRET_HEADER)?.trim();
  if (!expected || !received || !legacyEnabled()) return false;
  // SHA-256 de los dos lados: tiempo constante también respecto a la longitud.
  const ok = timingSafeEqual(
    createHash("sha256").update(expected).digest(),
    createHash("sha256").update(received).digest(),
  );
  if (ok) warnLegacy();
  return ok;
}

export type InternalVerification = "timed" | "untimed" | null;

/**
 * Comprueba la firma de una petición entrante. `body` es el cuerpo crudo; `undefined`
 * = no comprobarlo (solo el proxy, que no puede leerlo: el handler lo vuelve a mirar
 * entero). Devuelve el modo de la firma válida o `null`.
 */
export function verifyInternalSignature(
  request: Request,
  body?: SignableBody,
  now: number = Date.now(),
): InternalVerification {
  const key = secretKey();
  const signature = request.headers.get(INTERNAL_SIGNATURE_HEADER)?.trim() ?? "";
  const contentSha =
    request.headers.get(INTERNAL_CONTENT_HEADER)?.trim().toLowerCase() ?? "";
  const rawTimestamp = request.headers.get(INTERNAL_TIMESTAMP_HEADER)?.trim() ?? "";
  const nonce = request.headers.get(INTERNAL_NONCE_HEADER)?.trim() ?? "";
  if (
    !key ||
    !/^v1=[0-9a-f]{64}$/.test(signature) ||
    !/^[0-9a-f]{64}$/.test(contentSha) ||
    (nonce !== "" && !/^[0-9a-f]{16,64}$/.test(nonce))
  ) {
    return null;
  }
  const timed = rawTimestamp !== "";
  if (timed) {
    if (!/^\d{1,12}$/.test(rawTimestamp)) return null;
    const skew = Math.abs(Math.floor(now / 1000) - Number(rawTimestamp));
    if (skew > INTERNAL_SIGNATURE_TOLERANCE_SECONDS) return null;
  }
  if (body !== undefined && !safeEqual(contentSha, sha256Hex(body))) return null;
  const expected = `v1=${hmac(
    key,
    canonicalInternalRequest({
      method: request.method,
      path: requestPath(request.url),
      timestamp: timed ? rawTimestamp : null,
      contentSha,
      headers: request.headers,
      nonce,
    }),
  )}`;
  if (!safeEqual(expected, signature)) return null;
  return timed ? "timed" : "untimed";
}

/**
 * ¿Las cabeceras de la petición entrante son de WordPress (firma con hora válida, sin
 * comprobar el cuerpo) o traen el secreto antiguo durante la transición? Es la
 * comprobación SÍNCRONA del proxy, que solo decide si una ruta interna se libra de la
 * regla de hosts; la ruta comprueba después la petición entera con
 * `verifyInternalRequest`.
 */
export function hasValidInternalSecret(request: Request): boolean {
  if (request.headers.has(INTERNAL_SIGNATURE_HEADER)) {
    return verifyInternalSignature(request) === "timed";
  }
  return legacyMatches(request);
}

/**
 * ¿La petición entrante la firma WordPress? Firma CON hora y cuerpo incluido (se lee de
 * un clon, salvo que se pase ya leído: el handler puede seguir leyendo `request`). Es la
 * autenticación de las rutas del BFF que SOLO llama WordPress. Sin secreto
 * configurado, siempre `false`. Durante la transición acepta también la cabecera antigua.
 */
export async function verifyInternalRequest(
  request: Request,
  rawBody?: string,
): Promise<boolean> {
  if (!request.headers.has(INTERNAL_SIGNATURE_HEADER)) return legacyMatches(request);
  const body =
    rawBody ??
    (request.body === null ? "" : new Uint8Array(await request.clone().arrayBuffer()));
  return verifyInternalSignature(request, body) === "timed";
}

/**
 * @deprecated Desde la v2.20.0: el secreto viaja en claro. Usa `wpFetch` (o
 * `signInternalRequest`). Se mantiene mientras WordPress acepte la cabecera antigua
 * (hasta la v2.21.0) para no romper código de instancia que la use.
 */
export function internalSecretHeaders(): Record<string, string> {
  const secret = secretKey();
  return secret ? { [INTERNAL_SECRET_HEADER]: secret } : {};
}
