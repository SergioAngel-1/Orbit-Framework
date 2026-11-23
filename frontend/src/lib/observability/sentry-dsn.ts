// ============================================================================
//  DSN de Sentry: forma, parseo y comparación.
//
//  El DSN NO es un secreto: Sentry lo diseña para viajar en el navegador. Lo usan
//  el cliente (para inicializar el SDK), el túnel `/monitoring` (para comprobar
//  que el envelope que recibe es de NUESTRO proyecto) y el servidor (para
//  inicializar el SDK sin variables de entorno).
//
//  Dos niveles de confianza:
//   · por defecto (DSN de ENTORNO, `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN`, que
//     pone quien despliega): forma TOLERANTE — `http` o `https`, cualquier host
//     con puerto, prefijo de ruta (Sentry autoalojado bajo una subruta) y una
//     clave en cualquier formato. Solo se exige una clave, un host y un id de
//     proyecto numérico al final de la ruta;
//   · `saasOnly` (DSN del CMS, Control Center): forma ESTRICTA — `https`, clave
//     de 32 hexadecimales, host `sentry.io` o un subdominio suyo, sin puerto ni
//     prefijo. El túnel reenvía al host del DSN: aceptar cualquier host desde el
//     CMS convertiría un panel comprometido en un SSRF hacia la red interna.
//     Coincide con la validación de PHP
//     (`hwe-control-center/FieldTypes/SentryDsnType.php`): si una cambia, la otra.
//
//  El módulo es puro (sin `server-only`) a propósito: el navegador también lo
//  necesita.
// ============================================================================

export interface SentryDsn {
  readonly protocol: "https" | "http";
  /** Clave pública del proyecto. */
  readonly publicKey: string;
  /** Host de ingesta, con puerto si no es el por defecto (`sentry.interno:9000`). */
  readonly host: string;
  /** Prefijo de ruta antes del proyecto (`""` en Sentry SaaS; `/sentry` si se monta así). */
  readonly path: string;
  /** Id numérico del proyecto. */
  readonly projectId: string;
}

export interface ParseSentryDsnOptions {
  /** Forma estricta de Sentry SaaS (DSN que llega del CMS). */
  readonly saasOnly?: boolean;
}

/** ¿`sentry.io` o un subdominio suyo (`o0.ingest.us.sentry.io`)? */
export function isSentrySaasHost(host: string): boolean {
  const value = host.toLowerCase();
  return value === "sentry.io" || value.endsWith(".sentry.io");
}

/**
 * Parsea un DSN. Devuelve `null` si no tiene forma de DSN (o, con `saasOnly`, si
 * no es un DSN de Sentry SaaS). Lo que no pase se trata como «Sentry apagado»: es
 * mejor no enviar nada que enviar a un destino inventado.
 */
export function parseSentryDsn(
  raw: unknown,
  options: ParseSentryDsnOptions = {},
): SentryDsn | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const protocol =
    url.protocol === "https:" ? "https" : url.protocol === "http:" ? "http" : null;
  if (!protocol || !url.hostname || url.search || url.hash) return null;
  // `new URL` acepta `?`/`#` vacíos sin dejarlos en `search`/`hash`.
  if (/[?#]/.test(value)) return null;

  let publicKey: string;
  try {
    publicKey = decodeURIComponent(url.username);
  } catch {
    return null;
  }
  if (!publicKey) return null;

  const segments = url.pathname.replace(/\/+$/, "").split("/");
  const projectId = segments.pop() ?? "";
  // Los ids de proyecto de sentry.io ya pasan de 12 cifras (p. ej. 16 en 2026): se admite hasta 20.
  if (!/^\d{1,20}$/.test(projectId)) return null;
  const path = segments.join("/");

  if (options.saasOnly) {
    if (
      protocol !== "https" ||
      !/^[a-f0-9]{32}$/i.test(publicKey) ||
      url.password ||
      url.port ||
      path ||
      !isSentrySaasHost(url.hostname)
    ) {
      return null;
    }
  }

  return { protocol, publicKey, host: url.host.toLowerCase(), path, projectId };
}

/** ¿Tiene forma de DSN (tolerante; estricta con `saasOnly`)? */
export function isValidSentryDsn(
  raw: unknown,
  options: ParseSentryDsnOptions = {},
): boolean {
  return parseSentryDsn(raw, options) !== null;
}

/**
 * ¿Este DSN es del MISMO proyecto que el configurado?
 *
 * Compara esquema, host (con puerto), prefijo y proyecto — lo que exige el túnel
 * para no servir de proxy abierto. La clave pública no se compara: un envelope con
 * otra clave pero el mismo proyecto no es un riesgo (Sentry lo rechaza).
 */
export function isSameSentryProject(a: SentryDsn, b: SentryDsn): boolean {
  return (
    a.protocol === b.protocol &&
    a.host === b.host &&
    a.path === b.path &&
    a.projectId === b.projectId
  );
}

/**
 * URL de ingesta de envelopes de un DSN (`<esquema>://host<prefijo>/api/<proyecto>/envelope/`).
 * Es a donde el túnel reenvía; el cliente no la usa (usa `/monitoring`).
 */
export function sentryEnvelopeEndpoint(dsn: SentryDsn): string {
  return `${dsn.protocol}://${dsn.host}${dsn.path}/api/${dsn.projectId}/envelope/`;
}
