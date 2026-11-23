// ============================================================================
//  DSN de Sentry en el SERVIDOR: entorno o Control Center.
//
//  Prioridad (de más a menos):
//   1. `SENTRY_DSN` (y `NEXT_PUBLIC_SENTRY_DSN` como respaldo): manda siempre. Un
//      despliegue existente no cambia de comportamiento. Acepta hosts propios.
//   2. La config del CMS (`integrations.sentry_dsn`), que el operador pega en HWE
//      Control Center. Se aplica sin reconstruir la imagen. Solo `*.sentry.io`
//      (ver `sentry-dsn.ts`).
//
//  Cómo se obtiene del CMS:
//   - en cada lectura correcta de la config (`fetchRemoteConfig`) se aplica el DSN
//     que traiga, sin fetch extra. Es el camino normal y también el que APAGA: un
//     DSN vacío en una lectura correcta desactiva el envío;
//   - al arrancar, `sentry.server.config.ts` pide la config en segundo plano con
//     un timeout CORTO (2 s, un intento): WordPress lento no retrasa el boot;
//   - si al arrancar no llegó, se reintenta como mucho una vez por minuto, en el
//     primer error capturado o en la primera petición al túnel; nunca en cada
//     petición.
//
//  El estado vive en `globalThis`: Next empaqueta `instrumentation.ts` y las rutas
//  en grafos de módulos distintos, y los dos tienen que ver el mismo DSN (el SDK
//  de Sentry hace lo mismo con su propio estado).
//
//  El DSN NO se registra en logs (no es secreto, pero no aporta nada).
// ============================================================================

import "server-only";
import { logger } from "@/lib/observability/logger";
import { wpFetch } from "@/lib/wordpress/internal-fetch";
import { isValidSentryDsn } from "./sentry-dsn";

/** Timeout de la lectura de config al arrancar: corto a propósito (no bloquea el boot). */
export const SENTRY_DSN_FETCH_TIMEOUT_MS = 2_000;

/** Ventana mínima entre intentos de leer el DSN del CMS: como mucho uno por minuto. */
export const SENTRY_DSN_RETRY_MS = 60_000;

/** Se invoca cuando cambia el DSN efectivo (`null` = apagado). */
export type SentryDsnListener = (dsn: string | null) => void;

interface ServerDsnState {
  /** DSN del CMS (válido y de `*.sentry.io`), o `null` si está vacío o no llegó. */
  cmsDsn: string | null;
  /** ¿Se ha leído la config del CMS al menos una vez con éxito? */
  cmsKnown: boolean;
  /** Último intento de leer el DSN por cuenta propia (ms). */
  lastAttemptAt: number;
  listener: SentryDsnListener | null;
}

const STATE_KEY = Symbol.for("hwe.sentry.serverDsn");

function state(): ServerDsnState {
  const holder = globalThis as typeof globalThis & { [STATE_KEY]?: ServerDsnState };
  holder[STATE_KEY] ??= {
    cmsDsn: null,
    cmsKnown: false,
    lastAttemptAt: 0,
    listener: null,
  };
  return holder[STATE_KEY];
}

/** DSN de las variables de entorno. `NEXT_PUBLIC_SENTRY_DSN` sirve de respaldo. */
export function envSentryDsn(): string | null {
  for (const value of [process.env.SENTRY_DSN, process.env.NEXT_PUBLIC_SENTRY_DSN]) {
    const trimmed = value?.trim();
    if (trimmed && isValidSentryDsn(trimmed)) return trimmed;
  }
  return null;
}

/** DSN efectivo AHORA (entorno o CMS), sin preguntar al CMS. */
export function configuredSentryDsn(): string | null {
  return envSentryDsn() ?? state().cmsDsn;
}

/**
 * DSN que se publica al navegador para una config ya leída: el de entorno si
 * existe (manda) o el del CMS si es válido y de `*.sentry.io`. Lo usa el layout
 * raíz; así el navegador y el túnel siguen siempre al mismo DSN, y un
 * `SENTRY_DSN` definido solo en tiempo de ejecución también llega al navegador.
 */
export function publicSentryDsnFor(cmsValue: unknown): string | null {
  const env = envSentryDsn();
  if (env) return env;
  const value = typeof cmsValue === "string" ? cmsValue.trim() : "";
  return isValidSentryDsn(value, { saasOnly: true }) ? value : null;
}

/**
 * Registra al inicializador del SDK para que los cambios del DSN del CMS lo
 * activen o lo apaguen. Si ya había un DSN en memoria se le pasa en el acto: el
 * orden entre el arranque del SDK y la primera lectura de config no importa.
 */
export function setSentryDsnListener(fn: SentryDsnListener): void {
  const s = state();
  s.listener = fn;
  if (s.cmsDsn) fn(configuredSentryDsn());
}

/**
 * Aplica el DSN de una lectura CORRECTA de la config del CMS. Un vacío (o un valor
 * sin forma de DSN de `sentry.io`: el campo ya los descarta al guardar, pero la
 * config puede venir de una importación o de un WordPress manipulado) apaga.
 */
export function applySiteSentryDsn(raw: unknown): void {
  const s = state();
  const value = typeof raw === "string" ? raw.trim() : "";
  const next = isValidSentryDsn(value, { saasOnly: true }) ? value : null;
  s.cmsKnown = true;
  if (next === s.cmsDsn) return;
  s.cmsDsn = next;
  // Con DSN de entorno el del CMS no manda: no hay nada que avisar.
  if (!envSentryDsn()) s.listener?.(next);
}

/**
 * DSN efectivo, preguntando al CMS si todavía no se conoce. Devuelve `null` sin
 * DSN. Un fallo se registra y se reintenta como mucho una vez por minuto; nunca
 * lanza.
 */
export async function refreshServerSentryDsn(): Promise<string | null> {
  const env = envSentryDsn();
  if (env) return env;

  const s = state();
  if (s.cmsKnown) return s.cmsDsn;

  const now = Date.now();
  if (s.lastAttemptAt !== 0 && now - s.lastAttemptAt < SENTRY_DSN_RETRY_MS) return null;
  s.lastAttemptAt = now;

  try {
    const response = await wpFetch("/wp-json/hwe/v1/config", {
      cache: "no-store",
      signal: AbortSignal.timeout(SENTRY_DSN_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger.warn(
        { event: "sentry.dsn_unavailable", reason: `HTTP ${response.status}` },
        "No se pudo leer el DSN de Sentry de la config del CMS; se reintentará más tarde",
      );
      return null;
    }

    const config = (await response.json()) as {
      integrations?: { sentry_dsn?: unknown };
    };
    applySiteSentryDsn(config.integrations?.sentry_dsn);
    if (s.cmsDsn) {
      logger.info(
        { event: "sentry.dsn_from_cms" },
        "Sentry activado con el DSN del Control Center",
      );
    }
    return s.cmsDsn;
  } catch (error) {
    logger.warn(
      {
        event: "sentry.dsn_unreachable",
        reason: error instanceof Error ? `${error.name}: ${error.message}` : "error",
      },
      "El CMS no respondió al leer el DSN de Sentry; se reintentará más tarde",
    );
    return null;
  }
}

/** Solo tests: limpia el estado entre casos. */
export function resetSentryDsnStateForTests(): void {
  const s = state();
  s.cmsDsn = null;
  s.cmsKnown = false;
  s.lastAttemptAt = 0;
  s.listener = null;
}
