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
//  Si la página no lo lleva (layout de una instancia que no lo añadió, 404 global),
//  el cliente pregunta el DSN a `GET /monitoring` en su camino diferido.
// ============================================================================

import { safeJsonLd } from "@/lib/seo/safe-json-ld";
import { isValidSentryDsn } from "./sentry-dsn";

/** Id del bloque de datos (servidor y cliente lo comparten). */
export const SENTRY_RUNTIME_ELEMENT_ID = "hwe-sentry-runtime";

/** Forma del JSON que viaja al navegador. Solo el DSN: replay sigue siendo opt-in por entorno. */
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
 * Lee el DSN del `<script>` del layout. En el servidor (o si el elemento no
 * existe: página de error, 404 global sin layout de idioma) devuelve `null`.
 */
export function readRuntimeSentryDsn(): string | null {
  if (typeof document === "undefined") return null;
  const element = document.getElementById(SENTRY_RUNTIME_ELEMENT_ID);
  const raw = element?.textContent?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { dsn?: unknown };
    return typeof parsed.dsn === "string" && isValidSentryDsn(parsed.dsn)
      ? parsed.dsn.trim()
      : null;
  } catch {
    return null;
  }
}
