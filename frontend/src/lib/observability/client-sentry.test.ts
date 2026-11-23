// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// El SDK se mockea con una fábrica que solo se ejecuta si alguien lo importa:
// así se puede comprobar que, sin DSN, el módulo no llega a cargarlo.
const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  replayIntegration: vi.fn(() => ({ name: "Replay" })),
  browserTracingIntegration: vi.fn((options: unknown) => ({
    name: "BrowserTracing",
    options,
  })),
  captureException: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => sentry);

import {
  SENTRY_TUNNEL_PATH,
  clientSentryIntegrations,
  createClientSentry,
  fetchRuntimeSentryDsn,
  resetRuntimeSentryDsnRequestForTests,
  type SentrySdk,
} from "./client-sentry";
import { SENTRY_RUNTIME_ELEMENT_ID } from "./sentry-runtime-config";

const DSN = "https://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/1234567";

type InitOptions = {
  integrations: (
    defaults: Array<{ name: string }>,
  ) => Array<{ name: string; options?: unknown }>;
} & Record<string, unknown>;

/** Opciones con las que se llamó a `init` la última vez. */
function lastInit(): InitOptions {
  return sentry.init.mock.calls.at(-1)![0] as InitOptions;
}

/** Pinta el `<script>` de runtime que sirve el layout. */
function renderRuntimeScript(dsn: string): void {
  const script = document.createElement("script");
  script.id = SENTRY_RUNTIME_ELEMENT_ID;
  script.type = "application/json";
  script.textContent = JSON.stringify({ dsn });
  document.head.appendChild(script);
}

const sdk = sentry as unknown as SentrySdk;

function deferred() {
  let run: (() => void) | undefined;
  return {
    defer: (callback: () => void) => {
      run = callback;
    },
    start: () => run?.(),
  };
}

describe("createClientSentry", () => {
  it("sin DSN no carga, no inicializa y las transiciones son no-op", async () => {
    const loadSdk = vi.fn();
    const { defer, start } = deferred();
    const client = createClientSentry({ dsn: null, defer, loadSdk });

    await client.ready;

    expect(client.enabled).toBe(false);
    expect(start).not.toThrow();
    expect(loadSdk).not.toHaveBeenCalled();
    expect(sentry.init).not.toHaveBeenCalled();

    client.onRouterTransitionStart("/productos", "push");
    expect(loadSdk).not.toHaveBeenCalled();
    expect(sentry.captureRouterTransitionStart).not.toHaveBeenCalled();
  });

  it("con DSN espera al programador antes de importar el SDK", async () => {
    const { defer, start } = deferred();
    const loadSdk = vi.fn(async () => sdk);
    const client = createClientSentry({ dsn: DSN, replay: false, defer, loadSdk });

    expect(client.enabled).toBe(true);
    expect(loadSdk).not.toHaveBeenCalled();

    start();
    await client.ready;

    expect(loadSdk).toHaveBeenCalledTimes(1);
    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({ dsn: DSN, enabled: true }),
    );
    // Por defecto no se registra replay: ni la integración ni sus opciones.
    const options = lastInit();
    expect(options.integrations([{ name: "Breadcrumbs" }]).map((i) => i.name)).toEqual([
      "Breadcrumbs",
      "BrowserTracing",
    ]);
    expect(sentry.replayIntegration).not.toHaveBeenCalled();
    expect(options).not.toHaveProperty("replaysSessionSampleRate");
  });

  it("privacidad por defecto: sin PII, sin trazas, filtro y túnel propio", async () => {
    const { defer, start } = deferred();
    const client = createClientSentry({
      dsn: DSN,
      replay: false,
      defer,
      loadSdk: async () => sdk,
    });

    start();
    await client.ready;

    const options = lastInit();
    expect(options.sendDefaultPii).toBe(false);
    expect(options.tracesSampleRate).toBe(0);
    expect(options.tunnel).toBe(SENTRY_TUNNEL_PATH);
    expect(SENTRY_TUNNEL_PATH).toBe("/monitoring");
    expect(typeof options.beforeSend).toBe("function");
    expect(typeof options.beforeSendTransaction).toBe("function");
    expect(typeof options.beforeBreadcrumb).toBe("function");
  });

  it("browserTracing con linkPreviousTrace explícito en «off» (sin sessionStorage)", () => {
    const integrations = clientSentryIntegrations(
      sdk,
      [{ name: "BrowserTracing" }, { name: "Dedupe" }] as never,
      false,
    ) as Array<{ name: string; options?: unknown }>;

    // La de por defecto se sustituye: una sola, con la opción fijada.
    expect(integrations.filter((i) => i.name === "BrowserTracing")).toEqual([
      { name: "BrowserTracing", options: { linkPreviousTrace: "off" } },
    ]);
    expect(integrations.map((i) => i.name)).toContain("Dedupe");
    expect(integrations.map((i) => i.name)).not.toContain("Replay");
  });

  it("toma el DSN de runtime del layout cuando no hay variable de entorno", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    renderRuntimeScript(DSN);
    const { defer, start } = deferred();
    const loadSdk = vi.fn(async () => sdk);

    const client = createClientSentry({ replay: false, defer, loadSdk });
    expect(client.enabled).toBe(true);
    start();
    await client.ready;

    expect(loadSdk).toHaveBeenCalledTimes(1);
    expect(lastInit().dsn).toBe(DSN);
    document.getElementById(SENTRY_RUNTIME_ELEMENT_ID)?.remove();
    vi.unstubAllEnvs();
  });

  it("la variable de entorno manda sobre el DSN de runtime", async () => {
    const envDsn = "https://fedcba9876543210fedcba9876543210@sentry.example.com/9";
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", envDsn);
    renderRuntimeScript(DSN);
    const { defer, start } = deferred();

    const client = createClientSentry({
      replay: false,
      defer,
      loadSdk: async () => sdk,
    });
    start();
    await client.ready;

    expect(lastInit().dsn).toBe(envDsn);
    document.getElementById(SENTRY_RUNTIME_ELEMENT_ID)?.remove();
    vi.unstubAllEnvs();
  });

  it("sin DSN en ningún sitio: una sola consulta diferida y ni SDK ni más peticiones", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const loadSdk = vi.fn(async () => sdk);
    const fetchDsn = vi.fn(async () => null);
    const { defer, start } = deferred();

    const client = createClientSentry({ defer, loadSdk, fetchDsn });
    // Nada en el arranque: la consulta espera al camino diferido.
    expect(fetchDsn).not.toHaveBeenCalled();
    start();
    await client.ready;

    expect(fetchDsn).toHaveBeenCalledTimes(1);
    expect(client.enabled).toBe(false);
    expect(loadSdk).not.toHaveBeenCalled();

    // Las navegaciones posteriores no vuelven a preguntar ni cargan nada.
    client.onRouterTransitionStart("/productos", "push");
    client.onRouterTransitionStart("/carrito", "push");
    await Promise.resolve();
    expect(fetchDsn).toHaveBeenCalledTimes(1);
    expect(loadSdk).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("sin bloque de datos obtiene el DSN por el GET diferido y arranca", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const loadSdk = vi.fn(async () => sdk);
    const fetchDsn = vi.fn(async () => DSN);
    const { defer, start } = deferred();

    const client = createClientSentry({ replay: false, defer, loadSdk, fetchDsn });
    expect(fetchDsn).not.toHaveBeenCalled();
    expect(client.enabled).toBe(false);

    const boom = new Error("antes de saber el DSN");
    window.dispatchEvent(new ErrorEvent("error", { error: boom }));

    start();
    await client.ready;

    expect(fetchDsn).toHaveBeenCalledTimes(1);
    expect(client.enabled).toBe(true);
    expect(loadSdk).toHaveBeenCalledTimes(1);
    expect(lastInit().dsn).toBe(DSN);
    // El error de la espera no se pierde.
    expect(sentry.captureException).toHaveBeenCalledWith(boom);
    vi.unstubAllEnvs();
  });

  it("la primera navegación adelanta la consulta del DSN y conserva la transición", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const fetchDsn = vi.fn(async () => DSN);
    const { defer, start } = deferred();

    const client = createClientSentry({ defer, fetchDsn, loadSdk: async () => sdk });
    client.onRouterTransitionStart("/checkout", "push");
    await client.ready;
    start(); // el idle llega después: no repite la consulta

    expect(fetchDsn).toHaveBeenCalledTimes(1);
    expect(sentry.captureRouterTransitionStart).toHaveBeenCalledWith(
      "/checkout",
      "push",
    );
    vi.unstubAllEnvs();
  });

  it("con bloque de datos no hace el GET", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    renderRuntimeScript(DSN);
    const fetchDsn = vi.fn(async () => null);
    const { defer, start } = deferred();

    const client = createClientSentry({ defer, fetchDsn, loadSdk: async () => sdk });
    start();
    await client.ready;

    expect(fetchDsn).not.toHaveBeenCalled();
    expect(lastInit().dsn).toBe(DSN);
    document.getElementById(SENTRY_RUNTIME_ELEMENT_ID)?.remove();
    vi.unstubAllEnvs();
  });

  describe("fetchRuntimeSentryDsn", () => {
    afterEach(() => {
      resetRuntimeSentryDsnRequestForTests();
      vi.unstubAllGlobals();
    });

    it("una sola petición GET por carga de página, sin cookies", async () => {
      const fetchSpy = vi.fn(async () => Response.json({ dsn: DSN }));
      vi.stubGlobal("fetch", fetchSpy);

      const [a, b] = await Promise.all([
        fetchRuntimeSentryDsn(),
        fetchRuntimeSentryDsn(),
      ]);
      const c = await fetchRuntimeSentryDsn();

      expect([a, b, c]).toEqual([DSN, DSN, DSN]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/monitoring");
      expect(init).toMatchObject({ method: "GET", credentials: "omit" });
    });

    it("vacío, inválido, error HTTP o red caída = sin DSN", async () => {
      for (const response of [
        async () => Response.json({ dsn: "" }),
        async () => Response.json({ dsn: "https://sentry.io/settings/" }),
        async () => new Response("x", { status: 500 }),
        async () => {
          throw new TypeError("sin red");
        },
      ]) {
        resetRuntimeSentryDsnRequestForTests();
        vi.stubGlobal("fetch", vi.fn(response));
        expect(await fetchRuntimeSentryDsn()).toBeNull();
      }
    });
  });

  it("bloque presente con DSN vacío: ninguna petición, ni GET ni SDK", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    renderRuntimeScript("");
    const loadSdk = vi.fn(async () => sdk);
    const fetchDsn = vi.fn(async () => DSN);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { defer, start } = deferred();

    const client = createClientSentry({ defer, loadSdk, fetchDsn });
    start();
    await client.ready;
    client.onRouterTransitionStart("/productos", "push");
    await Promise.resolve();

    expect(client.enabled).toBe(false);
    expect(fetchDsn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(loadSdk).not.toHaveBeenCalled();
    document.getElementById(SENTRY_RUNTIME_ELEMENT_ID)?.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("un bloque con un valor que no es un DSN cuenta como apagado (sin GET)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    renderRuntimeScript("https://sentry.io/settings/");
    const loadSdk = vi.fn(async () => sdk);
    const fetchDsn = vi.fn(async () => DSN);
    const { defer, start } = deferred();

    const client = createClientSentry({ defer, loadSdk, fetchDsn });
    start();
    await client.ready;

    expect(client.enabled).toBe(false);
    expect(fetchDsn).not.toHaveBeenCalled();
    expect(loadSdk).not.toHaveBeenCalled();
    document.getElementById(SENTRY_RUNTIME_ELEMENT_ID)?.remove();
    vi.unstubAllEnvs();
  });

  it("si el <head> aún se parsea, vuelve a mirar el DSN en DOMContentLoaded", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const readyState = vi
      .spyOn(document, "readyState", "get")
      .mockReturnValue("loading");
    const { defer, start } = deferred();
    const loadSdk = vi.fn(async () => sdk);

    const client = createClientSentry({ replay: false, defer, loadSdk });
    expect(client.enabled).toBe(false);

    renderRuntimeScript(DSN);
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    expect(client.enabled).toBe(true);

    start();
    await client.ready;
    expect(loadSdk).toHaveBeenCalledTimes(1);

    readyState.mockRestore();
    document.getElementById(SENTRY_RUNTIME_ELEMENT_ID)?.remove();
    vi.unstubAllEnvs();
  });

  it("replay solo se registra con la opción explícita", async () => {
    const { defer, start } = deferred();
    const client = createClientSentry({
      dsn: DSN,
      replay: true,
      defer,
      loadSdk: async () => sdk,
    });

    start();
    await client.ready;

    const options = lastInit();
    expect(options.integrations([]).map((i) => i.name)).toEqual([
      "BrowserTracing",
      "Replay",
    ]);
    expect(sentry.replayIntegration).toHaveBeenCalledTimes(1);
    expect(options).toMatchObject({ replaysSessionSampleRate: 0.1 });
  });

  it("la primera navegación adelanta la carga y la transición no se pierde", async () => {
    const { defer } = deferred();
    const loadSdk = vi.fn(async () => sdk);
    const client = createClientSentry({ dsn: DSN, defer, loadSdk });

    client.onRouterTransitionStart("/carrito", "traverse");
    await client.ready;

    expect(loadSdk).toHaveBeenCalledTimes(1);
    expect(sentry.captureRouterTransitionStart).toHaveBeenCalledWith(
      "/carrito",
      "traverse",
    );

    // Una vez cargado, las siguientes transiciones van directas al SDK.
    client.onRouterTransitionStart("/checkout", "push");
    expect(sentry.captureRouterTransitionStart).toHaveBeenCalledWith(
      "/checkout",
      "push",
    );
  });

  it("conserva los errores de la ventana previa a la carga", async () => {
    const { defer, start } = deferred();
    const client = createClientSentry({
      dsn: DSN,
      defer,
      loadSdk: async () => sdk,
    });

    const boom = new Error("boom antes de Sentry");
    window.dispatchEvent(new ErrorEvent("error", { error: boom }));
    const rejection = new Error("promesa rechazada");
    window.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), { reason: rejection }),
    );

    start();
    await client.ready;

    expect(sentry.captureException).toHaveBeenCalledWith(boom);
    expect(sentry.captureException).toHaveBeenCalledWith(rejection);
  });

  it("si el SDK no carga, el arranque termina sin lanzar", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { defer, start } = deferred();
    const client = createClientSentry({
      dsn: DSN,
      defer,
      loadSdk: async () => {
        throw new Error("sin red");
      },
    });

    start();
    await expect(client.ready).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();

    warn.mockRestore();
  });

  it("sin programador explícito se carga sola tras la inactividad", async () => {
    const client = createClientSentry({ dsn: DSN, loadSdk: async () => sdk });

    await client.ready;

    expect(client.enabled).toBe(true);
    expect(sentry.init).toHaveBeenCalledWith(expect.objectContaining({ dsn: DSN }));
  });
});
