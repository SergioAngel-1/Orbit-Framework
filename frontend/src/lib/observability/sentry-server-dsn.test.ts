import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const wpFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wordpress/internal-fetch", () => ({
  wpFetch,
  wpBaseUrl: () => "http://wordpress",
}));
const logger = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({ logger }));

import {
  SENTRY_DSN_FETCH_TIMEOUT_MS,
  SENTRY_DSN_RETRY_MS,
  SENTRY_DSN_TTL_MS,
  applySiteSentryDsn,
  clearSentryDsnCache,
  configuredSentryDsn,
  publicSentryDsnFor,
  refreshServerSentryDsn,
  resetSentryDsnStateForTests,
  setSentryDsnListener,
} from "./sentry-server-dsn";

const KEY = "0123456789abcdef0123456789abcdef";
const CMS_DSN = `https://${KEY}@o0.ingest.us.sentry.io/1234567`;
const ENV_DSN = `https://${KEY}@sentry.example.com/7`;

function configResponse(dsn: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ integrations: { sentry_dsn: dsn } }),
  };
}

describe("DSN de Sentry en el servidor", () => {
  beforeEach(() => {
    resetSentryDsnStateForTests();
    wpFetch.mockReset();
    logger.warn.mockClear();
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe("prioridad entre entorno y CMS", () => {
    it("la variable de entorno manda sobre el DSN del Control Center", async () => {
      vi.stubEnv("SENTRY_DSN", ENV_DSN);
      applySiteSentryDsn(CMS_DSN);

      expect(configuredSentryDsn()).toBe(ENV_DSN);
      expect(await refreshServerSentryDsn()).toBe(ENV_DSN);
      expect(publicSentryDsnFor(CMS_DSN)).toBe(ENV_DSN);
      expect(wpFetch).not.toHaveBeenCalled();
    });

    it("NEXT_PUBLIC_SENTRY_DSN sirve de respaldo de SENTRY_DSN", () => {
      vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", ENV_DSN);
      expect(configuredSentryDsn()).toBe(ENV_DSN);
    });

    it("sin variable, vale el del CMS", () => {
      applySiteSentryDsn(CMS_DSN);
      expect(configuredSentryDsn()).toBe(CMS_DSN);
      expect(publicSentryDsnFor(CMS_DSN)).toBe(CMS_DSN);
    });

    it("una variable de entorno ilegible no cuenta y se avisa una sola vez, sin el valor", () => {
      vi.stubEnv("SENTRY_DSN", "no-es-un-dsn");
      applySiteSentryDsn(CMS_DSN);

      expect(configuredSentryDsn()).toBe(CMS_DSN);
      expect(configuredSentryDsn()).toBe(CMS_DSN);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const [fields, message] = logger.warn.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(fields).toEqual({
        event: "sentry.env_dsn_invalid",
        variable: "SENTRY_DSN",
      });
      expect(JSON.stringify([fields, message])).not.toContain("no-es-un-dsn");
    });

    it("el entorno admite un Sentry autoalojado: http, puerto y clave no hexadecimal", () => {
      vi.stubEnv("SENTRY_DSN", "http://clave@sentry.interno:9000/2");
      applySiteSentryDsn(CMS_DSN);

      expect(configuredSentryDsn()).toBe("http://clave@sentry.interno:9000/2");
      expect(publicSentryDsnFor(CMS_DSN)).toBe("http://clave@sentry.interno:9000/2");
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("el del CMS solo vale con host de sentry.io (el entorno admite autoalojado)", () => {
      applySiteSentryDsn(`https://${KEY}@sentry.example.com/7`);
      expect(configuredSentryDsn()).toBeNull();
      expect(publicSentryDsnFor(`https://${KEY}@sentry.example.com/7`)).toBeNull();
    });
  });

  it("vaciar el DSN en el CMS lo apaga y avisa al SDK", () => {
    const listener = vi.fn();
    setSentryDsnListener(listener);

    applySiteSentryDsn(CMS_DSN);
    applySiteSentryDsn(CMS_DSN); // sin cambios: no se repite el aviso
    applySiteSentryDsn("");

    expect(listener.mock.calls).toEqual([[CMS_DSN], [null]]);
    expect(configuredSentryDsn()).toBeNull();
  });

  it("un listener que llega tarde recibe el DSN ya conocido", () => {
    applySiteSentryDsn(CMS_DSN);
    const listener = vi.fn();
    setSentryDsnListener(listener);
    expect(listener).toHaveBeenCalledWith(CMS_DSN);
  });

  it("lee el DSN del CMS con timeout corto y sin caché", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    wpFetch.mockResolvedValueOnce(configResponse(CMS_DSN));

    expect(await refreshServerSentryDsn()).toBe(CMS_DSN);

    expect(wpFetch).toHaveBeenCalledWith(
      "/wp-json/hwe/v1/config",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(timeout).toHaveBeenCalledWith(SENTRY_DSN_FETCH_TIMEOUT_MS);
    expect(SENTRY_DSN_FETCH_TIMEOUT_MS).toBeLessThanOrEqual(2_000);
    // Ya conocido: no se vuelve a preguntar.
    await refreshServerSentryDsn();
    expect(wpFetch).toHaveBeenCalledTimes(1);
    timeout.mockRestore();
  });

  it("si WordPress no responde, no lanza y reintenta como mucho una vez por minuto", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    wpFetch.mockRejectedValue(new Error("ECONNREFUSED"));

    expect(await refreshServerSentryDsn()).toBeNull();
    expect(await refreshServerSentryDsn()).toBeNull();
    expect(wpFetch).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + SENTRY_DSN_RETRY_MS - 1);
    await refreshServerSentryDsn();
    expect(wpFetch).toHaveBeenCalledTimes(1);

    wpFetch.mockResolvedValueOnce(configResponse(CMS_DSN));
    vi.setSystemTime(Date.now() + 2);
    expect(await refreshServerSentryDsn()).toBe(CMS_DSN);
    expect(wpFetch).toHaveBeenCalledTimes(2);
  });

  it("una respuesta de error del CMS también espera un minuto", async () => {
    wpFetch.mockResolvedValue({ ok: false, status: 503 });

    expect(await refreshServerSentryDsn()).toBeNull();
    expect(await refreshServerSentryDsn()).toBeNull();
    expect(wpFetch).toHaveBeenCalledTimes(1);
  });

  it("el estado se comparte entre grafos de módulos (vive en globalThis)", async () => {
    applySiteSentryDsn(CMS_DSN);
    vi.resetModules();
    const fresh = await import("./sentry-server-dsn");
    expect(fresh.configuredSentryDsn()).toBe(CMS_DSN);
  });

  describe("caché en memoria del DSN del CMS", () => {
    it("con copia válida no vuelve a preguntar a WordPress", async () => {
      wpFetch.mockResolvedValue(configResponse(CMS_DSN));

      for (let i = 0; i < 5; i++) await refreshServerSentryDsn();

      expect(wpFetch).toHaveBeenCalledTimes(1);
    });

    it("al guardar el Control Center (caché vaciada) la siguiente lectura ya ve el DSN nuevo", async () => {
      const NEW_DSN = `https://${KEY}@o1.ingest.de.sentry.io/99`;
      wpFetch.mockResolvedValueOnce(configResponse(CMS_DSN));
      expect(await refreshServerSentryDsn()).toBe(CMS_DSN);

      wpFetch.mockResolvedValueOnce(configResponse(NEW_DSN));
      clearSentryDsnCache();

      expect(await refreshServerSentryDsn()).toBe(NEW_DSN);
      expect(wpFetch).toHaveBeenCalledTimes(2);
    });

    it("tras vaciarla, si WordPress falla se sigue con la última lectura buena", async () => {
      wpFetch.mockResolvedValueOnce(configResponse(CMS_DSN));
      await refreshServerSentryDsn();

      wpFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      clearSentryDsnCache();

      expect(await refreshServerSentryDsn()).toBe(CMS_DSN);
    });

    it("una lectura en vuelo de antes de vaciar la caché no la repuebla con el valor viejo", async () => {
      const NEW_DSN = `https://${KEY}@o1.ingest.de.sentry.io/99`;
      let releaseOld!: () => void;
      wpFetch.mockReturnValueOnce(
        new Promise((resolve) => {
          releaseOld = () => resolve(configResponse(CMS_DSN));
        }),
      );
      const old = refreshServerSentryDsn();

      clearSentryDsnCache();
      wpFetch.mockResolvedValueOnce(configResponse(NEW_DSN));
      expect(await refreshServerSentryDsn()).toBe(NEW_DSN);

      releaseOld();
      await old;
      expect(configuredSentryDsn()).toBe(NEW_DSN);
    });

    it("caducada (TTL de la config del sitio) se sirve y se refresca detrás", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const NEW_DSN = `https://${KEY}@o1.ingest.de.sentry.io/99`;
      wpFetch.mockResolvedValueOnce(configResponse(CMS_DSN));
      await refreshServerSentryDsn();

      vi.setSystemTime(Date.now() + SENTRY_DSN_TTL_MS);
      wpFetch.mockResolvedValueOnce(configResponse(NEW_DSN));
      // La petición no espera: sirve la copia y refresca detrás.
      expect(await refreshServerSentryDsn()).toBe(CMS_DSN);
      await vi.waitFor(() => expect(configuredSentryDsn()).toBe(NEW_DSN));
      expect(SENTRY_DSN_TTL_MS).toBe(300_000);
    });
  });
});
