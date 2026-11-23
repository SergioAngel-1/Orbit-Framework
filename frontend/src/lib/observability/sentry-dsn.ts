// ============================================================================
//  DSN de Sentry: forma, parseo y comparación.
//
//  El DSN NO es un secreto: Sentry lo diseña para viajar en el navegador. Lo usan
//  el cliente (para inicializar el SDK), el túnel `/monitoring` (para comprobar
//  que el envelope que recibe es de NUESTRO proyecto) y el servidor (para
//  inicializar el SDK sin variables de entorno).
//
//  Dos niveles de confianza:
//   · el DSN de ENTORNO (`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`) lo pone quien
//     despliega: se acepta cualquier host con la forma de un DSN (instalaciones
//     autoalojadas incluidas);
//   · el DSN del CMS (Control Center) solo vale con host `sentry.io` o un
//     subdominio suyo. El túnel reenvía al host del DSN: aceptar cualquier host
//     desde el CMS convertiría un panel comprometido en un SSRF hacia la red
//     interna. Coincide con la validación de PHP
//     (`hwe-control-center/FieldTypes/SentryDsnType.php`): si una cambia, la otra.
//
//  El módulo es puro (sin `server-only`) a propósito: el navegador también lo
//  necesita.
// ============================================================================

export interface SentryDsn {
  /** Siempre `https`: la ingesta de Sentry rechaza http salvo instalaciones locales. */
  readonly protocol: "https";
  /** Clave pública del proyecto (32 hex). */
  readonly publicKey: string;
  /** Host de ingesta, con puerto si lo lleva (`o0.ingest.us.sentry.io:443`). */
  readonly host: string;
  /** Id numérico del proyecto. */
  readonly projectId: string;
}

export interface ParseSentryDsnOptions {
  /** Solo `sentry.io` y sus subdominios, sin puerto (DSN que llega del CMS). */
  readonly saasOnly?: boolean;
}

const DSN_PATTERN =
  /^https:\/\/([a-f0-9]{32})@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::(\d{1,5}))?\/(\d{1,12})\/?$/i;

/** ¿`sentry.io` o un subdominio suyo (`o0.ingest.us.sentry.io`)? */
export function isSentrySaasHost(host: string): boolean {
  const value = host.toLowerCase();
  return value === "sentry.io" || value.endsWith(".sentry.io");
}

/**
 * Parsea un DSN. Devuelve `null` si no tiene la forma de un DSN de Sentry (o, con
 * `saasOnly`, si su host no es de `sentry.io`). Lo que no pase se trata como
 * «Sentry apagado»: es mejor no enviar nada que enviar a un destino inventado.
 */
export function parseSentryDsn(
  raw: unknown,
  options: ParseSentryDsnOptions = {},
): SentryDsn | null {
  if (typeof raw !== "string") return null;
  const match = DSN_PATTERN.exec(raw.trim());
  if (!match) return null;
  if (options.saasOnly && (match[3] !== undefined || !isSentrySaasHost(match[2]))) {
    return null;
  }
  return {
    protocol: "https",
    publicKey: match[1],
    host: match[3] ? `${match[2]}:${match[3]}` : match[2],
    projectId: match[4],
  };
}

/** ¿Tiene forma de DSN de Sentry? */
export function isValidSentryDsn(
  raw: unknown,
  options: ParseSentryDsnOptions = {},
): boolean {
  return parseSentryDsn(raw, options) !== null;
}

/**
 * ¿Este DSN es del MISMO proyecto que el configurado?
 *
 * Compara esquema, host y proyecto — lo que exige el túnel para no servir de
 * proxy abierto. La clave pública no se compara: un envelope con otra clave pero
 * el mismo proyecto no es un riesgo (Sentry lo rechaza). Se normaliza el puerto
 * por defecto para que `host` y `host:443` casen.
 */
export function isSameSentryProject(a: SentryDsn, b: SentryDsn): boolean {
  return (
    a.protocol === b.protocol &&
    normalizeHost(a.host) === normalizeHost(b.host) &&
    a.projectId === b.projectId
  );
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/:443$/, "");
}

/**
 * URL de ingesta de envelopes de un DSN (`https://host/api/<proyecto>/envelope/`).
 * Es a donde el túnel reenvía; el cliente no la usa (usa `/monitoring`).
 */
export function sentryEnvelopeEndpoint(dsn: SentryDsn): string {
  return `${dsn.protocol}://${dsn.host}/api/${dsn.projectId}/envelope/`;
}
