// ============================================================================
//  Config de Sentry en tiempo de ejecución para el NAVEGADOR.
//
//  El DSN no se hornea en el build: el componente de núcleo
//  `<SentryRuntimeConfig />` (`components/ui/sentry-runtime-config.tsx`) pinta un
//  `<script type="application/json" id="hwe-sentry-runtime">` con el DSN efectivo
//  del servidor (`SENTRY_DSN` si existe; si no, el del Control Center) y
//  `instrumentation-client.ts` lo lee al arrancar. Es un bloque de datos (no se
//  ejecuta), así que la CSP no tiene nada que autorizar.
//
//  Prioridad en el navegador: `NEXT_PUBLIC_SENTRY_DSN` horneado en el build manda;
//  si no existe, este `<script>`; si tampoco, el GET de abajo. Sin DSN no hay SDK.
//  El bloque se pinta SIEMPRE (`{"dsn":""}` sin DSN): así el cliente distingue
//  «Sentry apagado» (no hace nada) de «página sin bloque» (layout de una instancia
//  que no lo añadió, 404 global), donde pregunta a `GET /monitoring` en su camino
//  diferido.
// ============================================================================

import { safeJsonLd } from "@/lib/seo/safe-json-ld";
import { isValidSentryDsn } from "./sentry-dsn";

/** Id del bloque de datos (servidor y cliente lo comparten). */
export const SENTRY_RUNTIME_ELEMENT_ID = "hwe-sentry-runtime";

/**
 * Forma del JSON que viaja al navegador. Solo el DSN (`""` = apagado): replay
 * sigue siendo opt-in por entorno.
 */
export interface ClientSentryRuntimeConfig {
  dsn: string;
}

/** Serializa la config para el `<script>`. Escapa `</script>` como el JSON-LD. */
export function serializeClientSentryRuntimeConfig(
  config: ClientSentryRuntimeConfig,
): string {
  return safeJsonLd(config);
}

/**
 * Lee el bloque de datos del `<head>`. Distingue tres casos:
 *  · `string`    → hay bloque y trae un DSN válido;
 *  · `null`      → hay bloque pero sin DSN (vacío o inválido): Sentry apagado, y
 *                  el cliente NO pregunta al GET (el servidor ya lo dijo);
 *  · `undefined` → no hay bloque (layout de una instancia que no lo pinta, 404
 *                  global, o se lee en el servidor): el cliente preguntará al GET.
 */
export function readRuntimeSentryDsn(): string | null | undefined {
  if (typeof document === "undefined") return undefined;
  const element = document.getElementById(SENTRY_RUNTIME_ELEMENT_ID);
  if (!element) return undefined;
  try {
    const parsed = JSON.parse(element.textContent?.trim() || "{}") as { dsn?: unknown };
    return typeof parsed.dsn === "string" && isValidSentryDsn(parsed.dsn)
      ? parsed.dsn.trim()
      : null;
  } catch {
    return null;
  }
}
