// ============================================================================
//  Arranque DIFERIDO de Sentry en el navegador.
//
//  El SDK de cliente pesa ~178 kB gz con replay: importarlo de forma estática
//  desde `instrumentation-client.ts` lo metía en el bundle inicial de TODAS las
//  páginas, incluso sin DSN (`enabled: false` ahorraba peticiones, no bytes).
//
//  Reglas de este módulo:
//   - Sin DSN (ni `NEXT_PUBLIC_SENTRY_DSN` ni el del Control Center) no se importa
//     nada de Sentry: cero bytes del SDK. Si la página no trae el bloque de datos
//     del DSN (layout de una instancia), se hace UNA petición `GET /monitoring` en
//     el camino diferido para saberlo; ninguna más.
//   - Con DSN, el SDK se carga por import dinámico cuando el navegador queda
//     inactivo (o en la primera navegación del App Router, si llega antes).
//   - Sin almacenamiento en el navegador: el SDK solo escribe en tres casos y
//     ninguno está activo por defecto — `browserTracingIntegration` con
//     `linkPreviousTrace: "session-storage"` (aquí se fija `"off"`), el transporte
//     offline (IndexedDB; no se usa) y Replay (`sessionStorage`; opt-in).
//   - Replay es opt-in (`NEXT_PUBLIC_SENTRY_REPLAY=true`); por defecto no se
//     registra la integración.
//   - Los errores de la ventana previa a la carga se guardan en un buffer y se
//     envían al inicializar. Lo único que se pierde es lo que ocurra antes de
//     que se ejecute este script (que Next inyecta como módulo de arranque) y
//     los errores de recursos que el navegador no expone como `ErrorEvent.error`
//     (se envía el mensaje).
//
//  Los DSN NO son secretos: Sentry los diseña para viajar en el navegador. El DSN
//  puede venir horneado con `NEXT_PUBLIC_SENTRY_DSN` (manda); si no, del bloque de
//  datos del `<head>` (`sentry-runtime-config.ts`) o, sin él, de `GET /monitoring`
//  en el camino diferido. Así el operador de la tienda lo activa desde HWE Control
//  Center sin reconstruir, y sin que la instancia toque su layout.
//  Los eventos salen por el túnel `/monitoring` (mismo origen): así la CSP no
//  necesita autorizar el dominio de ingesta y el navegador no habla con Sentry.
// ============================================================================

import { beforeBreadcrumb, beforeSend, beforeSendTransaction } from "./sentry-privacy";
import { sentryTracesSampleRate } from "./sentry-sample-rate";
import { isValidSentryDsn } from "./sentry-dsn";
import { readRuntimeSentryDsn } from "./sentry-runtime-config";

export type SentrySdk = typeof import("@sentry/nextjs");

/** Cuántos errores/transiciones se guardan antes de inicializar. */
const BUFFER_LIMIT = 20;

/** Tope de espera del `requestIdleCallback` (ms). */
const IDLE_TIMEOUT_MS = 3000;

/** Túnel propio (mismo origen): ver `app/monitoring/route.ts`. */
export const SENTRY_TUNNEL_PATH = "/monitoring";

type SentryIntegration = ReturnType<SentrySdk["browserTracingIntegration"]>;

/**
 * Integraciones del cliente sobre las de por defecto de `@sentry/nextjs`:
 *
 *  · `BrowserTracing` se sustituye por una con `linkPreviousTrace: "off"`. El valor
 *    por defecto del SDK es `"in-memory"` (tampoco escribe), pero se fija explícito
 *    para que ninguna actualización ni ajuste la cambie a `"session-storage"`, que
 *    sí escribiría en `sessionStorage`. Se conserva la integración porque es la que
 *    instrumenta las navegaciones del App Router (`captureRouterTransitionStart`).
 *  · Replay solo si se activó de forma explícita (usa `sessionStorage`).
 */
export function clientSentryIntegrations(
  sdk: Pick<SentrySdk, "browserTracingIntegration" | "replayIntegration">,
  defaults: SentryIntegration[],
  replay: boolean,
): SentryIntegration[] {
  return [
    ...defaults.filter((integration) => integration.name !== "BrowserTracing"),
    sdk.browserTracingIntegration({ linkPreviousTrace: "off" }),
    ...(replay ? [sdk.replayIntegration() as SentryIntegration] : []),
  ];
}

/**
 * DSN público del cliente. `NEXT_PUBLIC_SENTRY_DSN` se inlinea al construir; si no
 * está, el del bloque de datos del `<head>`. Devuelve `null` si el bloque dice que
 * no hay DSN y `undefined` si no hay bloque (entonces se preguntará al GET).
 */
export function readClientSentryDsn(): string | null | undefined {
  const value = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
  if (value) return value;
  return readRuntimeSentryDsn();
}

/** Replay es opt-in explícito; cualquier otro valor (incluido `1`) es «no». */
export function clientSentryReplayEnabled(): boolean {
  return process.env.NEXT_PUBLIC_SENTRY_REPLAY === "true";
}

export interface ClientSentryOptions {
  /** DSN; `null` fuerza «sin Sentry». Por defecto, el de entorno o el del layout. */
  dsn?: string | null;
  /** Registra replay. Por defecto, `NEXT_PUBLIC_SENTRY_REPLAY`. */
  replay?: boolean;
  /** Programador del arranque (los tests lo controlan). */
  defer?: (run: () => void) => void;
  /**
   * Cargador del SDK. Obligatorio para inicializar: el import dinámico vive en
   * `instrumentation-client.ts` (entry) y solo se pide cuando hay DSN, así que el
   * chunk de Sentry no se descarga en una visita sin monitorización.
   */
  loadSdk?: () => Promise<SentrySdk>;
  /**
   * Pide el DSN al núcleo (`GET /monitoring`) cuando la página no trae el bloque de
   * datos. Por defecto, `fetchRuntimeSentryDsn` (una petición por carga de página).
   */
  fetchDsn?: () => Promise<string | null>;
}

/** Petición única por carga de página: el resultado se guarda en memoria. */
let runtimeDsnRequest: Promise<string | null> | null = null;

/**
 * DSN público efectivo pedido al núcleo (`GET /monitoring`), para las páginas cuyo
 * layout (de la instancia) no pinta el bloque de datos. Sin cookies
 * (`credentials: "omit"`); cualquier fallo o respuesta sin DSN válido es «sin
 * Sentry». Se hace UNA vez por carga de página aunque se llame varias.
 */
export function fetchRuntimeSentryDsn(): Promise<string | null> {
  runtimeDsnRequest ??= fetch(SENTRY_TUNNEL_PATH, {
    method: "GET",
    credentials: "omit",
    headers: { accept: "application/json" },
  })
    .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
    .then((body) => {
      const value =
        body && typeof body === "object" ? (body as { dsn?: unknown }).dsn : null;
      return typeof value === "string" && isValidSentryDsn(value) ? value.trim() : null;
    })
    .catch(() => null);
  return runtimeDsnRequest;
}

/** Solo tests: olvida la petición en memoria. */
export function resetRuntimeSentryDsnRequestForTests(): void {
  runtimeDsnRequest = null;
}

export interface ClientSentry {
  /** Resuelve cuando termina el intento de carga (al instante sin DSN). */
  readonly ready: Promise<void>;
  /** `false` sin DSN: no se importa ni se inicializa nada. */
  readonly enabled: boolean;
  /** Función que `instrumentation-client.ts` exporta para Next. */
  onRouterTransitionStart(
    href: string,
    navigationType: "push" | "replace" | "traverse",
  ): void;
}

/**
 * Programa la carga para cuando el navegador esté inactivo. Importante: no se
 * ejecuta durante el arranque, así que el chunk de Sentry no compite con el
 * bundle que pinta la página.
 */
function scheduleWhenIdle(run: () => void): void {
  if (typeof window === "undefined") return;

  const start = () => {
    const requestIdle = window.requestIdleCallback;
    if (typeof requestIdle === "function") {
      requestIdle(run, { timeout: IDLE_TIMEOUT_MS });
    } else {
      // Safari (y navegadores sin requestIdleCallback): siguiente macrotarea.
      window.setTimeout(run, 0);
    }
  };

  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

/**
 * Crea el arranque del cliente. `instrumentation-client.ts` crea uno por página;
 * los tests crean los suyos con el cargador y el programador inyectados.
 */
export function createClientSentry(options: ClientSentryOptions = {}): ClientSentry {
  const replay = options.replay ?? clientSentryReplayEnabled();
  // Se fijan al resolver el DSN (al crear o, si el `<head>` aún se parseaba, en
  // `DOMContentLoaded`): ver `resolveDsn` más abajo.
  let dsn: string | null = null;
  let enabled = false;

  const loadSdk: (() => Promise<SentrySdk>) | null = options.loadSdk ?? null;

  const bufferedErrors: unknown[] = [];
  const bufferedTransitions: Array<{
    href: string;
    navigationType: "push" | "replace" | "traverse";
  }> = [];

  let sdk: SentrySdk | null = null;
  let sdkPromise: Promise<SentrySdk | null> | null = null;
  let bufferInstalled = false;
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const onError = (event: Event) => {
    const errorEvent = event as ErrorEvent;
    bufferedErrors.push(errorEvent.error ?? errorEvent.message);
    if (bufferedErrors.length > BUFFER_LIMIT) bufferedErrors.shift();
  };
  const onUnhandledRejection = (event: Event) => {
    bufferedErrors.push((event as PromiseRejectionEvent).reason);
    if (bufferedErrors.length > BUFFER_LIMIT) bufferedErrors.shift();
  };

  const installErrorBuffer = () => {
    if (bufferInstalled || typeof window === "undefined") return;
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    bufferInstalled = true;
  };

  const removeErrorBuffer = () => {
    if (!bufferInstalled) return;
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
    bufferInstalled = false;
  };

  const ensureSdk = (): Promise<SentrySdk | null> => {
    if (!enabled) return Promise.resolve(null);
    if (sdk) return Promise.resolve(sdk);
    if (sdkPromise) return sdkPromise;
    if (!loadSdk) {
      console.warn("[hwe] sentry: DSN configurado sin cargador del SDK");
      resolveReady();
      return Promise.resolve(null);
    }

    sdkPromise = loadSdk()
      .then((loaded) => {
        loaded.init({
          dsn: dsn as string,
          environment: process.env.NODE_ENV,
          enabled: true,
          // Monitorización de errores, no analítica: sin datos personales.
          sendDefaultPii: false,
          // Trazas solo con variable explícita; por defecto 0 (solo errores).
          tracesSampleRate: sentryTracesSampleRate(
            process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE,
          ),
          beforeSend,
          beforeSendTransaction,
          beforeBreadcrumb,
          // Los envelopes salen por nuestro túnel: mismo origen (CSP intacta) y el
          // navegador no habla directamente con Sentry.
          tunnel: SENTRY_TUNNEL_PATH,
          integrations: (defaults) =>
            clientSentryIntegrations(loaded, defaults, replay),
          ...(replay
            ? { replaysSessionSampleRate: 0.1, replaysOnErrorSampleRate: 1.0 }
            : {}),
        });

        sdk = loaded;

        // El SDK ya instaló sus handlers globales: el buffer deja de hacer falta.
        removeErrorBuffer();
        for (const error of bufferedErrors.splice(0)) loaded.captureException(error);
        for (const transition of bufferedTransitions.splice(0)) {
          loaded.captureRouterTransitionStart(
            transition.href,
            transition.navigationType,
          );
        }

        return loaded;
      })
      .catch((error: unknown) => {
        // Sin SDK no hay observabilidad, pero la tienda debe seguir funcionando.
        console.warn("[hwe] sentry: no se pudo cargar el SDK de cliente", error);
        return null;
      });

    return sdkPromise;
  };

  const schedule = (run: () => void) => {
    if (options.defer) {
      options.defer(run);
    } else if (typeof window !== "undefined") {
      scheduleWhenIdle(run);
    } else {
      // Importado en el servidor (tests, SSR accidental): no cargar el SDK.
      resolveReady();
    }
  };

  const begin = (resolved: string) => {
    dsn = resolved;
    enabled = true;
    installErrorBuffer();
    schedule(() => {
      void ensureSdk().finally(resolveReady);
    });
  };

  // Sin bloque de datos en el `<head>` (el layout de la instancia no lo pinta): el
  // DSN se pide al núcleo, pero SOLO en el camino diferido (inactividad o primera
  // navegación), nunca en el arranque. Sin DSN, ni SDK ni más peticiones.
  const fetchDsn = options.fetchDsn ?? fetchRuntimeSentryDsn;
  let pendingRemote = false;
  let remoteRequest: Promise<void> | null = null;

  const resolveRemote = (): Promise<void> => {
    remoteRequest ??= fetchDsn()
      .catch(() => null)
      .then((remote) => {
        pendingRemote = false;
        if (!remote) {
          removeErrorBuffer();
          bufferedErrors.length = 0;
          bufferedTransitions.length = 0;
          return;
        }
        dsn = remote;
        enabled = true;
        return ensureSdk().then(() => undefined);
      })
      .finally(resolveReady);
    return remoteRequest;
  };

  const beginRemote = () => {
    if (!options.defer && typeof window === "undefined") {
      resolveReady();
      return;
    }
    pendingRemote = true;
    // Los errores de la espera no se pierden si al final hay DSN.
    installErrorBuffer();
    schedule(() => {
      void resolveRemote();
    });
  };

  // Resolución del DSN. El `<script>` de runtime vive en el `<head>`, que llega en
  // el primer trozo del HTML, pero los scripts de Next son `async`: si este módulo
  // se evalúa antes de que el parser lo alcance, se vuelve a mirar en
  // `DOMContentLoaded` antes de recurrir al GET.
  if (options.dsn !== undefined) {
    if (options.dsn) begin(options.dsn);
    else resolveReady();
  } else {
    // `string` = DSN; `null` = el bloque dice que no hay (ni GET ni SDK);
    // `undefined` = no hay bloque (GET diferido).
    const settle = (found: string | null | undefined) => {
      if (found) begin(found);
      else if (found === null) resolveReady();
      else beginRemote();
    };
    const now = readClientSentryDsn();
    if (now !== undefined) {
      settle(now);
    } else if (typeof document !== "undefined" && document.readyState === "loading") {
      document.addEventListener(
        "DOMContentLoaded",
        () => settle(readClientSentryDsn()),
        {
          once: true,
        },
      );
    } else {
      settle(undefined);
    }
  }

  return {
    ready,
    get enabled() {
      return enabled;
    },
    onRouterTransitionStart(href, navigationType) {
      if (sdk) {
        sdk.captureRouterTransitionStart(href, navigationType);
        return;
      }
      if (!enabled && !pendingRemote) return;

      if (bufferedTransitions.length >= BUFFER_LIMIT) bufferedTransitions.shift();
      bufferedTransitions.push({ href, navigationType });
      // Una navegación es actividad real: adelanta la carga (o la consulta del DSN)
      // si el idle no llegó.
      if (enabled) void ensureSdk().finally(resolveReady);
      else void resolveRemote();
    },
  };
}
