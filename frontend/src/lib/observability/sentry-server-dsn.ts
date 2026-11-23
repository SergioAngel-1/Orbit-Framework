// ============================================================================
//  DSN de Sentry en el SERVIDOR: entorno o Control Center.
//
//  Prioridad (de más a menos):
//   1. `SENTRY_DSN` (y `NEXT_PUBLIC_SENTRY_DSN` como respaldo): manda siempre. Lo
//      pone quien despliega, así que su forma es TOLERANTE (`http`, puerto, host
//      propio, prefijo de ruta, clave en cualquier formato: Sentry autoalojado).
//      Una variable no vacía que ni así se puede leer se ignora con un aviso
//      (`sentry.env_dsn_invalid`, uno por valor) en vez de en silencio.
//   2. El DSN del CMS (`integrations.sentry_dsn`), que el operador pega en HWE
//      Control Center. Se aplica sin reconstruir la imagen. Solo `*.sentry.io`
//      (ver `sentry-dsn.ts`).
//
//  Cómo se obtiene del CMS — caché EN MEMORIA, como `lib/payments/credentials.ts`:
//   - se lee `/wp-json/hwe/v1/config` sin Data Cache (`no-store`, 2 s de timeout,
//     una sola lectura en vuelo por proceso) la primera vez que alguien lo
//     necesita: el arranque, el GET y el túnel de `/monitoring` y el primer error;
//   - la copia vale `SENTRY_DSN_TTL_MS` (lo mismo que la caché de la config del
//     sitio); pasado ese plazo se sirve y se refresca detrás;
//   - **`/api/revalidate` la vacía al guardar el Control Center** (tag
//     `site-config`) y lanza una lectura nueva: la siguiente petición ya ve el DSN
//     nuevo. No se usa la config ISR (`getSiteConfig`) porque su revalidación es
//     stale-while-revalidate: la primera petición tras guardar vería el valor
//     viejo, y una página servida desde caché ni siquiera la lee;
//   - si WordPress falla se sigue con la última lectura buena y no se reintenta
//     antes de `SENTRY_DSN_RETRY_MS`; una lectura en vuelo de antes de vaciar la
//     caché no la vuelve a llenar con el valor viejo.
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

/** Timeout de la lectura del CMS: corto a propósito (no bloquea el boot ni el GET). */
export const SENTRY_DSN_FETCH_TIMEOUT_MS = 2_000;

/** Validez de la copia en memoria: el mismo ritmo que la caché de la config del sitio. */
export const SENTRY_DSN_TTL_MS = 300_000;

/** Tras un fallo de WordPress, no se reintenta antes de esto. */
export const SENTRY_DSN_RETRY_MS = 60_000;

/** Se invoca cuando cambia el DSN efectivo (`null` = apagado). */
export type SentryDsnListener = (dsn: string | null) => void;

interface ServerDsnState {
  /** DSN del CMS (válido y de `*.sentry.io`), o `null` si está vacío o no llegó. */
  cmsDsn: string | null;
  /** Cuándo se leyó por última vez con éxito; `0` = desconocido o caché vaciada. */
  fetchedAt: number;
  /** Último fallo leyendo el CMS (ms). */
  lastFailureAt: number;
  /** Sube al vaciar la caché: una lectura anterior no debe repoblarla. */
  generation: number;
  /** Lectura del CMS en vuelo: la comparten todas las peticiones del proceso. */
  inFlight: Promise<void> | null;
  /** Valores de entorno ilegibles de los que ya se avisó. */
  warnedEnv: Set<string>;
  listener: SentryDsnListener | null;
}

const STATE_KEY = Symbol.for("hwe.sentry.serverDsn");

function state(): ServerDsnState {
  const holder = globalThis as typeof globalThis & { [STATE_KEY]?: ServerDsnState };
  holder[STATE_KEY] ??= {
    cmsDsn: null,
    fetchedAt: 0,
    lastFailureAt: 0,
    generation: 0,
    inFlight: null,
    warnedEnv: new Set(),
    listener: null,
  };
  return holder[STATE_KEY];
}

/**
 * DSN de las variables de entorno (forma tolerante). `NEXT_PUBLIC_SENTRY_DSN`
 * sirve de respaldo. Una variable no vacía que no se puede leer se avisa una vez.
 */
export function envSentryDsn(): string | null {
  const s = state();
  for (const name of ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"] as const) {
    const trimmed = process.env[name]?.trim();
    if (!trimmed) continue;
    if (isValidSentryDsn(trimmed)) return trimmed;
    const key = `${name}\u0000${trimmed}`;
    if (!s.warnedEnv.has(key)) {
      s.warnedEnv.add(key);
      // Sin el valor: puede ser otra cosa pegada por error.
      logger.warn(
        { event: "sentry.env_dsn_invalid", variable: name },
        `${name} no tiene forma de DSN de Sentry (esquema://clave@host/proyecto): se ignora`,
      );
    }
  }
  return null;
}

/** DSN efectivo AHORA (entorno o última copia del CMS), sin preguntar al CMS. */
export function configuredSentryDsn(): string | null {
  return envSentryDsn() ?? state().cmsDsn;
}

/**
 * DSN que se publica al navegador para una config ya leída: el de entorno si
 * existe (manda) o el del CMS si es válido y de `*.sentry.io`. Lo usa el bloque
 * de datos del `<head>` (`components/ui/sentry-runtime-config.tsx`).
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
 * orden entre el arranque del SDK y la primera lectura no importa.
 */
export function setSentryDsnListener(fn: SentryDsnListener): void {
  const s = state();
  s.listener = fn;
  if (s.cmsDsn) fn(configuredSentryDsn());
}

/**
 * Aplica el DSN de una lectura CORRECTA del CMS. Un vacío (o un valor sin forma
 * de DSN de `sentry.io`: el campo ya los descarta al guardar, pero la config
 * puede venir de una importación o de un WordPress manipulado) apaga.
 */
export function applySiteSentryDsn(raw: unknown): void {
  const s = state();
  const value = typeof raw === "string" ? raw.trim() : "";
  const next = isValidSentryDsn(value, { saasOnly: true }) ? value : null;
  s.fetchedAt = Date.now();
  if (next === s.cmsDsn) return;
  s.cmsDsn = next;
  // Con DSN de entorno el del CMS no manda: no hay nada que avisar.
  if (!envSentryDsn()) s.listener?.(next);
}

/** Una sola lectura del CMS en vuelo; su resultado no entra si se vació la caché. */
function readCmsOnce(): Promise<void> {
  const s = state();
  if (s.inFlight) return s.inFlight;
  const startedAt = s.generation;
  const read = (async () => {
    try {
      const response = await wpFetch("/wp-json/hwe/v1/config", {
        cache: "no-store",
        signal: AbortSignal.timeout(SENTRY_DSN_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const config = (await response.json()) as {
        integrations?: { sentry_dsn?: unknown };
      };
      if (s.generation !== startedAt) return;
      const before = s.cmsDsn;
      applySiteSentryDsn(config.integrations?.sentry_dsn);
      if (s.cmsDsn && s.cmsDsn !== before) {
        logger.info(
          { event: "sentry.dsn_from_cms" },
          "Sentry activado con el DSN del Control Center",
        );
      }
    } catch (error) {
      // Un fallo de una lectura ya descartada no frena a la nueva.
      if (s.generation === startedAt) s.lastFailureAt = Date.now();
      logger.warn(
        {
          event: "sentry.dsn_unreachable",
          reason: error instanceof Error ? `${error.name}: ${error.message}` : "error",
          stale: s.cmsDsn !== null,
        },
        "No se pudo leer el DSN de Sentry del CMS; se usa la última lectura y se reintentará más tarde",
      );
    }
  })().finally(() => {
    if (s.inFlight === read) s.inFlight = null;
  });
  s.inFlight = read;
  return read;
}

/**
 * DSN efectivo, leyendo el CMS si no hay copia válida. Devuelve `null` sin DSN.
 * Nunca lanza. Sin copia (arranque o caché recién vaciada) espera a la lectura;
 * con copia caducada la sirve y refresca detrás.
 */
export async function refreshServerSentryDsn(): Promise<string | null> {
  const env = envSentryDsn();
  if (env) return env;

  const s = state();
  const now = Date.now();
  const mayRetry =
    s.lastFailureAt === 0 || now - s.lastFailureAt >= SENTRY_DSN_RETRY_MS;

  if (s.fetchedAt === 0) {
    if (s.inFlight || mayRetry) await readCmsOnce();
  } else if (now - s.fetchedAt >= SENTRY_DSN_TTL_MS && !s.inFlight && mayRetry) {
    void readCmsOnce();
  }
  return s.cmsDsn;
}

/**
 * Vacía la copia del CMS (al guardar el Control Center: `/api/revalidate` con el
 * tag `site-config`). Conserva el último DSN como respaldo por si WordPress falla
 * en la lectura siguiente.
 */
export function clearSentryDsnCache(): void {
  const s = state();
  s.generation += 1;
  s.fetchedAt = 0;
  s.lastFailureAt = 0;
  s.inFlight = null;
}

/** Solo tests: limpia el estado entre casos. */
export function resetSentryDsnStateForTests(): void {
  const s = state();
  s.cmsDsn = null;
  s.fetchedAt = 0;
  s.lastFailureAt = 0;
  s.generation += 1;
  s.inFlight = null;
  s.warnedEnv.clear();
  s.listener = null;
}
