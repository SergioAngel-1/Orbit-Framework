import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const getSiteConfig = vi.hoisted(() => vi.fn());
vi.mock("@/lib/config", () => ({ getSiteConfig }));
vi.mock("@/lib/wordpress/internal-fetch", () => ({
  wpFetch: vi.fn(),
  wpBaseUrl: () => "http://wordpress",
}));

import { SentryRuntimeConfig } from "./sentry-runtime-config";
import { resetSentryDsnStateForTests } from "@/lib/observability/sentry-server-dsn";

const KEY = "0123456789abcdef0123456789abcdef";
const DSN = `https://${KEY}@o0.ingest.us.sentry.io/1234567`;

async function markup(props?: { cmsDsn?: string }) {
  const element = await SentryRuntimeConfig(props);
  return element ? renderToStaticMarkup(element) : "";
}

describe("SentryRuntimeConfig (bloque de datos de núcleo)", () => {
  beforeEach(() => {
    resetSentryDsnStateForTests();
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    getSiteConfig.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("pinta el DSN del CMS como bloque JSON no ejecutable", async () => {
    expect(await markup({ cmsDsn: DSN })).toBe(
      `<script id="hwe-sentry-runtime" type="application/json">{"dsn":"${DSN}"}</script>`,
    );
  });

  it("sin prop lee la config del sitio (una línea en el layout de la instancia)", async () => {
    getSiteConfig.mockResolvedValue({ integrations: { sentry_dsn: DSN } });
    expect(await markup()).toContain(`"dsn":"${DSN}"`);
  });

  it("sin DSN, o con uno inválido o fuera de sentry.io, pinta el bloque vacío (el cliente no hace el GET)", async () => {
    const empty = `<script id="hwe-sentry-runtime" type="application/json">{"dsn":""}</script>`;
    expect(await markup({ cmsDsn: "" })).toBe(empty);
    expect(await markup({ cmsDsn: "https://sentry.io/settings/" })).toBe(empty);
    expect(await markup({ cmsDsn: `https://${KEY}@intranet.example.com/1` })).toBe(
      empty,
    );
  });

  it("la variable de entorno manda", async () => {
    const envDsn = `https://${KEY}@sentry.example.com/7`;
    vi.stubEnv("SENTRY_DSN", envDsn);
    expect(await markup({ cmsDsn: DSN })).toContain(`"dsn":"${envDsn}"`);
  });
});
