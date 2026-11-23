import "server-only";
import { getSiteConfig } from "@/lib/config";
import {
  SENTRY_RUNTIME_ELEMENT_ID,
  serializeClientSentryRuntimeConfig,
} from "@/lib/observability/sentry-runtime-config";
import { publicSentryDsnFor } from "@/lib/observability/sentry-server-dsn";

/**
 * Bloque de datos con el DSN público de Sentry para el `<head>` (Server Component
 * de núcleo).
 *
 * Es una OPTIMIZACIÓN: sin él, el navegador pregunta el DSN a `GET /monitoring`
 * en su camino diferido (una petición por carga de página). Con él, se ahorra esa
 * petición. Un layout de instancia lo añade con una línea dentro de su `<head>`:
 *
 *   <head><SentryRuntimeConfig /></head>
 *
 * Publica el DSN efectivo (`SENTRY_DSN` si existe; si no, el del Control Center,
 * validado). SIN DSN también se pinta, con `{"dsn":""}`: así el navegador sabe que
 * Sentry está apagado y no hace el GET. Es `type="application/json"`: no se
 * ejecuta y la CSP no cambia.
 * `cmsDsn` permite pasar el valor de una config ya leída; si no, se lee con
 * `getSiteConfig()` (memoizada por petición).
 */
export async function SentryRuntimeConfig({ cmsDsn }: { cmsDsn?: string } = {}) {
  const value = cmsDsn ?? (await getSiteConfig()).integrations.sentry_dsn;
  const dsn = publicSentryDsnFor(value) ?? "";
  return (
    <script
      id={SENTRY_RUNTIME_ELEMENT_ID}
      type="application/json"
      dangerouslySetInnerHTML={{ __html: serializeClientSentryRuntimeConfig({ dsn }) }}
    />
  );
}
