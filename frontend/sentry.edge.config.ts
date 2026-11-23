// ============================================================================
//  Sentry en el runtime edge (middleware / proxy).
//
//  Solo variables de entorno: el edge no debe ir a buscar la config del CMS en
//  cada isolate (ni al arrancar), y los errores del middleware son pocos. Una
//  instancia que quiera monitorizarlos puede definir `SENTRY_DSN`; el camino
//  normal —el DSN del Control Center— cubre navegador y servidor Node.
//
//  La privacidad se aplica igual que en el resto (`beforeSend`/`beforeBreadcrumb`)
//  y no hay trazas por defecto.
// ============================================================================

import * as Sentry from "@sentry/nextjs";
import {
  beforeBreadcrumb,
  beforeSend,
  beforeSendTransaction,
} from "@/lib/observability/sentry-privacy";
import { sentryTracesSampleRate } from "@/lib/observability/sentry-sample-rate";

const dsn = process.env.SENTRY_DSN;

Sentry.init({
  dsn,
  environment: process.env.NODE_ENV,
  tracesSampleRate: sentryTracesSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE),
  enabled: !!dsn,
  sendDefaultPii: false,
  beforeSend,
  beforeSendTransaction,
  beforeBreadcrumb,
});
