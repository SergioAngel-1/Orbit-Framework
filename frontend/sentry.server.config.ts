// ============================================================================
//  Sentry en el servidor Next (Node).
//
//  El DSN sale de `SENTRY_DSN` o, si no existe, de la config del CMS
//  (`integrations.sentry_dsn` del Control Center). Esa segunda vía permite
//  activar la monitorización sin reconstruir la imagen — ver
//  `lib/observability/sentry-server-dsn.ts` para la prioridad, el timeout corto
//  del arranque y el reintento (como mucho una vez por minuto).
//
//  Cambios del DSN del CMS con el proceso en marcha:
//   · aparece un DSN → `Sentry.init` en ese momento;
//   · se vacía → los eventos se descartan desde ya (puerta en `beforeSend`);
//   · cambia a OTRO proyecto → también se descartan, y se avisa en el log: el SDK
//     de Node no admite cambiar de DSN en caliente, así que el servidor vuelve a
//     enviar tras reiniciar el proceso (no hace falta reconstruir). El navegador y
//     el túnel sí siguen el DSN nuevo al instante.
//
//  Privacidad: `sendDefaultPii` en falso, sin usuario, sin cookies ni cabeceras,
//  URLs sin query y sin trazas por defecto (`lib/observability/sentry-privacy.ts`).
//  El evento del servidor viaja directo a Sentry: el túnel es solo del navegador.
// ============================================================================

import * as Sentry from "@sentry/nextjs";
import { logger } from "@/lib/observability/logger";
import {
  beforeBreadcrumb,
  beforeSend,
  beforeSendTransaction,
} from "@/lib/observability/sentry-privacy";
import { sentryTracesSampleRate } from "@/lib/observability/sentry-sample-rate";
import {
  configuredSentryDsn,
  refreshServerSentryDsn,
  setSentryDsnListener,
} from "@/lib/observability/sentry-server-dsn";

/** DSN con el que se llamó a `Sentry.init` (una vez por proceso). */
let initializedDsn: string | null = null;
/** ¿Se envían eventos? Falso sin DSN o si el DSN actual ya no es el inicializado. */
let active = false;
/** Último DSN distinto del inicializado del que ya se avisó (un aviso por cambio). */
let warnedDsn: string | null = null;

export function isServerSentryActive(): boolean {
  return active;
}

/** Ajusta el SDK al DSN efectivo. Idempotente; nunca lanza. */
function syncServerSentry(dsn: string | null): void {
  if (!dsn) {
    active = false;
    return;
  }
  if (initializedDsn === null) {
    Sentry.init({
      dsn,
      environment: process.env.NODE_ENV,
      enabled: true,
      // Monitorización técnica de errores, no analítica: nada que identifique al visitante.
      sendDefaultPii: false,
      tracesSampleRate: sentryTracesSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE),
      // La puerta va antes del filtro: apagado desde el panel = no sale nada.
      beforeSend: (event) => (active ? beforeSend(event) : null),
      beforeSendTransaction: (event) => (active ? beforeSendTransaction(event) : null),
      beforeBreadcrumb,
    });
    initializedDsn = dsn;
    active = true;
    // Sin el DSN en el log: basta saber que está activo.
    logger.info({ event: "sentry.server_initialized" }, "Sentry del servidor activo");
    return;
  }
  active = dsn === initializedDsn;
  if (!active && warnedDsn !== dsn) {
    warnedDsn = dsn;
    logger.warn(
      { event: "sentry.dsn_changed" },
      "El DSN de Sentry cambió: el servidor no enviará eventos hasta reiniciar el proceso (navegador y túnel ya usan el nuevo)",
    );
  }
}

/**
 * Asegura el SDK con el DSN actual. Sin DSN conocido, pregunta al CMS (con su
 * ventana de un minuto). Nunca lanza: un fallo de observabilidad no puede tumbar
 * una petición.
 */
export async function ensureServerSentry(): Promise<boolean> {
  try {
    syncServerSentry(configuredSentryDsn() ?? (await refreshServerSentryDsn()));
  } catch {
    // La observabilidad nunca rompe una petición.
  }
  return active;
}

// Un DSN que llegue (o se vacíe) en una lectura de la config ajusta el SDK sin
// esperar a nada más: es el camino normal, la primera página ya trae la config.
setSentryDsnListener(syncServerSentry);

// Arranque: con `SENTRY_DSN` se inicializa en el acto; sin él, se pregunta al CMS
// en segundo plano con timeout corto (el `register()` no se bloquea).
void ensureServerSentry();
