/**
 * Tasa de muestreo de trazas de Sentry.
 *
 * Por defecto **0**: solo errores. Una traza de rendimiento no es necesaria para
 * depurar un fallo y multiplica el volumen (y los datos) que sale del servidor.
 * Solo se activa con una variable explícita (`SENTRY_TRACES_SAMPLE_RATE` en el
 * servidor, `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` en el navegador), con un
 * valor entre 0 y 1; cualquier otra cosa cae a 0.
 */
export function sentryTracesSampleRate(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) return 0;
  return value;
}
