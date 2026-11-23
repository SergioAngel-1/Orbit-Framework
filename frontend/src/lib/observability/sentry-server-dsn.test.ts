import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const wpFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wordpress/internal-fetch", () => ({
  wpFetch,
  wpBaseUrl: () => "http://wordpress",
}));

import {
  SENTRY_DSN_FETCH_TIMEOUT_MS,
  SENTRY_DSN_RETRY_MS,
  applySiteSentryDsn,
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

    it("una variable de entorno sin forma de DSN no cuenta", () => {
      vi.stubEnv("SENTRY_DSN", "no-es-un-dsn");
      applySiteSentryDsn(CMS_DSN);
      expect(configuredSentryDsn()).toBe(CMS_DSN);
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
});
