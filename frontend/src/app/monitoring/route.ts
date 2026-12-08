// ============================================================================
//  Túnel de Sentry (`/monitoring`).
//
//  El SDK del navegador envía sus envelopes AQUÍ (mismo origen) en lugar de a
//  `*.ingest.sentry.io`: la CSP no necesita autorizar ningún host externo
//  (`connect-src 'self'` ya lo cubre), el navegador no habla con Sentry y ni la
//  IP ni las cookies del visitante viajan a un tercero.
//
//  Garantías (si alguna falla, no se reenvía nada):
//   · sin DSN configurado es inerte (204) y no toca la red;
//   · solo acepta el cuerpo de un envelope: el SDK lo manda sin `Content-Type`
//     propio, así que llega como `text/plain` (o `application/x-sentry-envelope`
//     si otro cliente lo declara); cualquier otro tipo es 415;
//   · el DSN de la cabecera del envelope tiene que ser del MISMO proyecto que el
//     configurado (host y proyecto): no sirve de proxy abierto hacia otro;
//   · tope duro de tamaño del cuerpo y límite de envíos por IP (la IP solo se usa
//     para contar, no se reenvía);
//   · se reenvía solo a la ingesta del DSN CONFIGURADO, con cabeceras construidas
//     desde cero (ni `X-Forwarded-For`, ni cookies, ni `Authorization`) y sin
//     seguir redirecciones.
//
//  `GET /monitoring` es el canal de NÚCLEO por el que el navegador conoce el DSN
//  cuando la página no trae el bloque de datos del `<head>` (las vistas de
//  `app/[locale]/` son de la instancia y una instancia existente no lo tiene):
//  devuelve SOLO `{"dsn": "<DSN público efectivo>"}` (o `""`), con caché corta,
//  sin cookies ni sesión. El cliente lo pide en su camino diferido, nunca en el
//  arranque (`lib/observability/client-sentry.ts`).
//
//  Está fuera de `/api` y del matcher de `proxy.ts` (sin i18n, sesión ni CSRF: es
//  un endpoint de máquina). El cuerpo se reenvía como bytes: con replay activado
//  un envelope puede llevar partes binarias.
// ============================================================================

import { measurementAllowed } from "@/lib/hosts/measurement";
import { scopeOfRequest } from "@/lib/hosts/route";
import { NextResponse } from "next/server";
import { BodyTooLarge, readBytesBody } from "@/lib/api/body";
import { getClientIp } from "@/lib/http/request-ip";
import {
  isSameSentryProject,
  parseSentryDsn,
  sentryEnvelopeEndpoint,
} from "@/lib/observability/sentry-dsn";
import { refreshServerSentryDsn } from "@/lib/observability/sentry-server-dsn";
import { rateLimit } from "@/lib/security/rate-limit";

/** Un envelope de error no se acerca; con replay, un segmento comprimido tampoco. */
const MAX_ENVELOPE_BYTES = 512 * 1024;

/** Envíos por IP y minuto: un navegador con un bucle de errores no agota la cuota. */
const RATE_LIMIT = 60;
const RATE_WINDOW_SECONDS = 60;

/** Timeout del reenvío a Sentry: no dejamos colgada la petición del navegador. */
const FORWARD_TIMEOUT_MS = 10_000;

/** Tipos con los que llega un envelope (`text/plain` es el del `fetch` del SDK). */
const ACCEPTED_CONTENT_TYPES = new Set([
  "",
  "text/plain",
  "application/x-sentry-envelope",
]);

/** Cabeceras de Sentry que el SDK lee para frenar (se devuelven tal cual). */
const UPSTREAM_HEADERS = ["x-sentry-rate-limits", "retry-after"] as const;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function empty(status: number, headers?: HeadersInit): NextResponse {
  return new NextResponse(null, { status, headers });
}

/** Lee la cabecera del envelope (su primera línea, JSON) y devuelve su `dsn`. */
function envelopeHeaderDsn(body: Buffer): unknown {
  const newline = body.indexOf(0x0a);
  const firstLine = (newline === -1 ? body : body.subarray(0, newline)).toString(
    "utf8",
  );
  if (!firstLine.trim()) return undefined;
  try {
    const header = JSON.parse(firstLine) as { dsn?: unknown } | null;
    return header && typeof header === "object" ? header.dsn : undefined;
  } catch {
    return undefined;
  }
}

/** Segundos que el navegador (o una caché intermedia) reutiliza la respuesta del GET. */
const DSN_MAX_AGE_SECONDS = 60;

/**
 * DSN público efectivo: `SENTRY_DSN` si existe (manda) o el del Control Center
 * (solo `*.sentry.io`). Nada más: ni la config, ni estado, ni cabeceras propias
 * de la petición. Un DSN es público por diseño de Sentry.
 */
export async function GET(): Promise<NextResponse> {
  let dsn = "";
  try {
    const value = await refreshServerSentryDsn();
    dsn = value && parseSentryDsn(value) ? value : "";
  } catch {
    dsn = "";
  }
  return NextResponse.json(
    { dsn },
    {
      headers: {
        "Cache-Control": `public, max-age=${DSN_MAX_AGE_SECONDS}`,
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  // Tiendas por host: desde un ámbito sin medición no se reenvía nada a Sentry.
  if (!measurementAllowed(scopeOfRequest(request))) return empty(204);

  // 1) DSN configurado (entorno o Control Center). Sin él, inerte.
  const expected = parseSentryDsn(await refreshServerSentryDsn());
  if (!expected) return empty(204);

  // 2) Solo el cuerpo de un envelope.
  const contentType = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!ACCEPTED_CONTENT_TYPES.has(contentType)) return empty(415);

  // 3) Límite de envíos por IP (mitigación: sin Redis no limita, como el BFF).
  const limited = await rateLimit(
    `sentry-tunnel:${getClientIp(request)}`,
    RATE_LIMIT,
    RATE_WINDOW_SECONDS,
  );
  if (!limited.success) {
    return empty(429, { "Retry-After": String(limited.retryAfter) });
  }

  // 4) Tope de cuerpo (cuenta bytes reales, también en chunked).
  let body: Buffer;
  try {
    body = await readBytesBody(request, MAX_ENVELOPE_BYTES);
  } catch (error) {
    return empty(error instanceof BodyTooLarge ? 413 : 400);
  }

  // 5) El DSN de la cabecera del envelope tiene que ser del proyecto configurado.
  const received = parseSentryDsn(envelopeHeaderDsn(body));
  if (!received) return empty(400);
  if (!isSameSentryProject(received, expected)) return empty(403);

  // 6) Reenvío a la ingesta del DSN configurado. Nada del visitante.
  try {
    const upstream = await fetch(sentryEnvelopeEndpoint(expected), {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body: new Uint8Array(body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
    const headers = new Headers();
    for (const name of UPSTREAM_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    // 200 y 429 se devuelven tal cual (el SDK respeta el freno de Sentry); el resto
    // de fallos de Sentry es 502, sin filtrar su respuesta.
    const status = upstream.ok ? 200 : upstream.status === 429 ? 429 : 502;
    return empty(status, headers);
  } catch {
    return empty(502);
  }
}
