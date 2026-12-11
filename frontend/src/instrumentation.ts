// ============================================================================
//  Instrumentación de Next.js (observabilidad).
//
//  - `register()` corre una vez al arrancar el servidor: punto de inicialización
//    para un SDK de observabilidad (p. ej. Sentry: `Sentry.init({ dsn })`).
//  - `onRequestError` captura errores no controlados de Server Components y
//    Route Handlers y los registra de forma estructurada (pino). Es el lugar
//    natural para reenviarlos a Sentry/Datadog.
//
//  Mantener este archivo sin dependencias pesadas: el logger es server-only y
//  el SDK de errores se cablea aquí. El DSN de Sentry sale de `SENTRY_DSN` o,
//  si no existe, del Control Center (`integrations.sentry_dsn`); ver
//  `sentry.server.config.ts` y `lib/observability/sentry-server-dsn.ts`.
// ============================================================================

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Inicialización del SDK de Sentry (servidor) — Sentry v9+ recomienda
    // cargar la config desde `register()` en lugar de la carga implícita.
    await import("../sentry.server.config");

    // Guard de arranque: aborta en producción con secretos por defecto/cortos.
    const { assertSecrets } = await import("@/lib/security/secret-guard");
    assertSecrets();

    const { logger } = await import("@/lib/observability/logger");
    logger.info({ event: "server_start" }, "Frontend iniciado");

    // Los idiomas de `routing.ts` y de `i18n.locales` (Control Center) deben
    // coincidir. Sin esperar: WordPress puede estar arrancando y el aviso no debe
    // retrasar el servidor (`checkLocalesAgainstConfig` nunca lanza).
    const { checkLocalesAgainstConfig } = await import("@/lib/i18n/locale-check");
    void checkLocalesAgainstConfig();
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    // Inicialización del SDK de Sentry para el runtime edge (middleware).
    await import("../sentry.edge.config");
  }
}

export async function onRequestError(
  error: unknown,
  request: {
    path?: string;
    method?: string;
    headers?: Record<string, string | string[] | undefined>;
  },
) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logger } = await import("@/lib/observability/logger");
  logger.error(
    {
      event: "request_error",
      path: request?.path,
      method: request?.method,
      err:
        error instanceof Error ? { message: error.message, name: error.name } : error,
    },
    "Error no controlado en una petición",
  );
  // El primer error es un buen momento para reintentar el DSN del CMS si al
  // arrancar no llegó (como mucho una vez por minuto; ver `sentry-server-dsn.ts`).
  try {
    const { ensureServerSentry } = await import("../sentry.server.config");
    if (await ensureServerSentry()) {
      const Sentry = await import("@sentry/nextjs");
      // El host va con el evento para que `sentry-privacy` sepa si es un host cerrado
      // (tiendas por host) y quite su ruta antes de enviarlo.
      const host = request?.headers?.host;
      Sentry.captureException(error, {
        extra: {
          path: request?.path,
          method: request?.method,
          ...(typeof host === "string" ? { host } : {}),
        },
      });
    }
  } catch {
    // Si Sentry falla, no bloquear la respuesta.
  }
}
