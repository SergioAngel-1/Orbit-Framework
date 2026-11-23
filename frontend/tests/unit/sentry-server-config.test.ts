import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ErrorEvent } from "@sentry/core";

// ============================================================================
//  `sentry.server.config.ts`: arranque del SDK del servidor con el DSN de entorno
//  o el del Control Center, sin bloquear el boot y siguiendo los cambios del
//  panel (aparece → init; se vacía → no sale nada; cambia → no sale nada hasta
//  reiniciar).
// ============================================================================

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);

const wpFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wordpress/internal-fetch", () => ({
  wpFetch,
  wpBaseUrl: () => "http://wordpress",
}));

import {
  applySiteSentryDsn,
  resetSentryDsnStateForTests,
} from "@/lib/observability/sentry-server-dsn";

const KEY = "0123456789abcdef0123456789abcdef";
const CMS_DSN = `https://${KEY}@o0.ingest.us.sentry.io/1234567`;
const OTHER_DSN = `https://${KEY}@o0.ingest.us.sentry.io/7654321`;
const ENV_DSN = `https://${KEY}@sentry.example.com/7`;

type InitOptions = {
  dsn: string;
  sendDefaultPii: boolean;
  tracesSampleRate: number;
  beforeSend: (event: ErrorEvent) => ErrorEvent | null;
};

async function loadConfig() {
  vi.resetModules();
  return import("../../sentry.server.config");
}

function initOptions(): InitOptions {
  return sentry.init.mock.calls.at(-1)![0] as InitOptions;
}

const event = () =>
  ({ message: "boom", user: { ip_address: "1.2.3.4" } }) as unknown as ErrorEvent;

describe("sentry.server.config", () => {
  beforeEach(() => {
    resetSentryDsnStateForTests();
    sentry.init.mockReset();
    wpFetch.mockReset();
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", undefined as unknown as string);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("con SENTRY_DSN inicializa en el arranque sin preguntar al CMS", async () => {
    vi.stubEnv("SENTRY_DSN", ENV_DSN);
    const config = await loadConfig();

    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(initOptions()).toMatchObject({
      dsn: ENV_DSN,
      sendDefaultPii: false,
      tracesSampleRate: 0,
    });
    expect(wpFetch).not.toHaveBeenCalled();
    expect(config.isServerSentryActive()).toBe(true);
    // El filtro de privacidad va en `beforeSend`.
    expect(initOptions().beforeSend(event())?.user).toBeUndefined();
  });

  it("sin variable ni respuesta del CMS no bloquea ni inicializa", async () => {
    let release!: () => void;
    wpFetch.mockReturnValue(
      new Promise((_resolve, reject) => {
        release = () => reject(new Error("timeout"));
      }),
    );

    const config = await loadConfig(); // no espera a WordPress

    expect(sentry.init).not.toHaveBeenCalled();
    expect(config.isServerSentryActive()).toBe(false);
    release();
  });

  it("toma el DSN del CMS al arrancar", async () => {
    wpFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ integrations: { sentry_dsn: CMS_DSN } }),
    });

    const config = await loadConfig();
    await config.ensureServerSentry();

    expect(initOptions().dsn).toBe(CMS_DSN);
  });

  it("sigue los cambios del panel: aparece, se vacía y cambia de proyecto", async () => {
    wpFetch.mockResolvedValue({ ok: false, status: 503 });
    const config = await loadConfig();
    await config.ensureServerSentry();
    expect(sentry.init).not.toHaveBeenCalled();

    // El DSN llega con una lectura de la config: init en ese momento.
    applySiteSentryDsn(CMS_DSN);
    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(config.isServerSentryActive()).toBe(true);
    const { beforeSend } = initOptions();
    expect(beforeSend(event())).not.toBeNull();

    // Se vacía en el panel: los eventos se descartan desde ya.
    applySiteSentryDsn("");
    expect(config.isServerSentryActive()).toBe(false);
    expect(beforeSend(event())).toBeNull();

    // Otro proyecto: tampoco se envía (hasta reiniciar), sin re-inicializar.
    applySiteSentryDsn(OTHER_DSN);
    expect(config.isServerSentryActive()).toBe(false);
    expect(beforeSend(event())).toBeNull();
    expect(sentry.init).toHaveBeenCalledTimes(1);

    // Vuelve el DSN original: se reanuda.
    applySiteSentryDsn(CMS_DSN);
    expect(beforeSend(event())).not.toBeNull();
  });

  it("las trazas solo con variable explícita", async () => {
    vi.stubEnv("SENTRY_DSN", ENV_DSN);
    vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", "0.25");
    await loadConfig();
    expect(initOptions().tracesSampleRate).toBe(0.25);
  });
});
