import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `wpFetch` se simula: el túnel nunca debe salir a la red en los tests (ni al
// WordPress interno). Por defecto el CMS no tiene el Control Center (404).
const wpFetch = vi.hoisted(() => vi.fn(async () => ({ ok: false, status: 404 })));
vi.mock("@/lib/wordpress/internal-fetch", () => ({
  wpFetch,
  wpBaseUrl: () => "http://wordpress",
}));

// El límite por IP se controla desde cada caso (sin Redis sería fail-open).
const rateLimit = vi.hoisted(() =>
  vi.fn(async () => ({ success: true, remaining: 59, retryAfter: 0, limit: 60 })),
);
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit }));

import { GET, POST } from "@/app/monitoring/route";
import {
  applySiteSentryDsn,
  clearSentryDsnCache,
  resetSentryDsnStateForTests,
} from "@/lib/observability/sentry-server-dsn";

const KEY = "0123456789abcdef0123456789abcdef";
const DSN = `https://${KEY}@o0.ingest.us.sentry.io/1234567`;
const INGEST = "https://o0.ingest.us.sentry.io/api/1234567/envelope/";

function envelope(dsn: string): string {
  return [
    JSON.stringify({ dsn, sdk: { name: "sentry.javascript.nextjs" } }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({ message: "boom" }),
  ].join("\n");
}

function request(
  options: {
    dsn?: string;
    body?: BodyInit;
    contentType?: string | null;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers(options.headers);
  // El `fetch` del SDK manda el envelope como string sin cabecera propia: llega
  // como `text/plain;charset=UTF-8`.
  const contentType =
    options.contentType === undefined
      ? "text/plain;charset=UTF-8"
      : options.contentType;
  if (contentType !== null) headers.set("content-type", contentType);
  return new Request("http://localhost/monitoring", {
    method: "POST",
    headers,
    body: options.body ?? envelope(options.dsn ?? DSN),
  });
}

function stubUpstream(response: Response = new Response(null, { status: 200 })) {
  const fetchSpy = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => response,
  );
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

describe("/monitoring (túnel de Sentry)", () => {
  beforeEach(() => {
    resetSentryDsnStateForTests();
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    wpFetch.mockClear();
    rateLimit.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sin DSN configurado es inerte (204) y no reenvía nada", async () => {
    const fetchSpy = stubUpstream();

    const response = await POST(request());

    expect(response.status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("sin DSN pregunta al CMS como mucho una vez por minuto", async () => {
    stubUpstream();

    await POST(request());
    await POST(request());

    expect(wpFetch).toHaveBeenCalledTimes(1);
  });

  it("reenvía el envelope del SDK (text/plain) a la ingesta del DSN configurado", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();
    const body = envelope(DSN);

    const response = await POST(request({ body }));

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(INGEST);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(Buffer.from(init.body as Uint8Array).toString("utf8")).toBe(body);
  });

  it("usa el DSN del Control Center si no hay variable de entorno", async () => {
    applySiteSentryDsn(DSN);
    const fetchSpy = stubUpstream();

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(fetchSpy.mock.calls[0][0]).toBe(INGEST);
  });

  it("al vaciar el DSN en el Control Center el túnel vuelve a ser inerte", async () => {
    applySiteSentryDsn(DSN);
    applySiteSentryDsn("");
    const fetchSpy = stubUpstream();

    expect((await POST(request())).status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("un DSN del CMS con un host que no es de sentry.io no activa el túnel (anti-SSRF)", async () => {
    applySiteSentryDsn(`https://${KEY}@intranet.example.com/1234567`);
    const fetchSpy = stubUpstream();

    const response = await POST(
      request({ dsn: `https://${KEY}@intranet.example.com/1234567` }),
    );

    expect(response.status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("no reenvía la IP, las cookies ni la autenticación del visitante", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();

    await POST(
      request({
        headers: {
          "x-forwarded-for": "203.0.113.7, 10.0.0.1",
          "x-real-ip": "203.0.113.7",
          forwarded: "for=203.0.113.7",
          "cf-connecting-ip": "203.0.113.7",
          cookie: "hwe_auth=jwt",
          authorization: "Bearer abc",
          "user-agent": "Navegador/1.0",
          referer: "https://tienda.example/checkout?token=abc",
        },
      }),
    );

    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    const forwarded = [...new Headers(init.headers).keys()];
    expect(forwarded).toEqual(["content-type"]);
    expect(new Headers(init.headers).get("content-type")).toBe(
      "application/x-sentry-envelope",
    );
  });

  it("rechaza un envelope de otro proyecto o de otro host (no es un proxy abierto)", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();

    const otherProject = await POST(
      request({ dsn: `https://${KEY}@o0.ingest.us.sentry.io/999` }),
    );
    const otherHost = await POST(
      request({ dsn: `https://${KEY}@evil.example.com/1234567` }),
    );

    expect(otherProject.status).toBe(403);
    expect(otherHost.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rechaza cuerpos enormes sin reenviarlos", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();

    const huge = envelope(DSN) + "\n" + "x".repeat(600 * 1024);
    const response = await POST(request({ body: huge }));

    expect(response.status).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("acepta el tipo del envelope o ninguno, y rechaza cualquier otro", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();

    expect(
      (await POST(request({ contentType: "application/x-sentry-envelope" }))).status,
    ).toBe(200);
    expect((await POST(request({ contentType: "application/json" }))).status).toBe(415);
    expect(
      (await POST(request({ contentType: "multipart/form-data; boundary=x" }))).status,
    ).toBe(415);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("un envelope sin DSN o mal formado se rechaza", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();

    expect((await POST(request({ body: "no-json\n{}\n{}" }))).status).toBe(400);
    expect((await POST(request({ body: JSON.stringify({ sdk: {} }) }))).status).toBe(
      400,
    );
    expect((await POST(request({ body: "" }))).status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reenvía los bytes tal cual (partes binarias incluidas)", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();
    const binary = Buffer.concat([
      Buffer.from(
        `${JSON.stringify({ dsn: DSN })}\n{"type":"replay_recording","length":4}\n`,
      ),
      Buffer.from([0x00, 0xff, 0x80, 0x0a]),
    ]);

    await POST(request({ body: binary, contentType: null }));

    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(Buffer.from(init.body as Uint8Array).equals(binary)).toBe(true);
  });

  it("aplica el límite por IP y responde 429 con Retry-After", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const fetchSpy = stubUpstream();
    rateLimit.mockResolvedValueOnce({
      success: false,
      remaining: 0,
      retryAfter: 30,
      limit: 60,
    });

    const response = await POST(
      request({ headers: { "x-forwarded-for": "203.0.113.7" } }),
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(rateLimit).toHaveBeenCalledWith("sentry-tunnel:203.0.113.7", 60, 60);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("devuelve el freno de Sentry (429) y oculta sus demás fallos tras un 502", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    stubUpstream(
      new Response("cuota", {
        status: 429,
        headers: {
          "retry-after": "60",
          "x-sentry-rate-limits": "60:error:organization",
          "set-cookie": "x=y",
        },
      }),
    );

    const limited = await POST(request());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-sentry-rate-limits")).toBe("60:error:organization");
    expect(limited.headers.get("set-cookie")).toBeNull();
    expect(await limited.text()).toBe("");

    stubUpstream(new Response("detalles internos", { status: 500 }));
    const failed = await POST(request());
    expect(failed.status).toBe(502);
    expect(await failed.text()).toBe("");
  });

  describe("GET: DSN público para el navegador (canal de núcleo)", () => {
    const ENV_DSN = `https://${KEY}@sentry.example.com/7`;

    async function get() {
      const response = await GET();
      return { response, body: (await response.json()) as Record<string, unknown> };
    }

    it("sin DSN devuelve vacío, con caché corta y sin cookies", async () => {
      const { response, body } = await get();

      expect(response.status).toBe(200);
      expect(body).toEqual({ dsn: "" });
      expect(response.headers.get("cache-control")).toBe("public, max-age=60");
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("devuelve el DSN del Control Center y nada más", async () => {
      applySiteSentryDsn(DSN);

      const { body } = await get();

      expect(body).toEqual({ dsn: DSN });
      expect(Object.keys(body)).toEqual(["dsn"]);
    });

    it("la variable de entorno manda sobre el DSN del Control Center", async () => {
      vi.stubEnv("SENTRY_DSN", ENV_DSN);
      applySiteSentryDsn(DSN);

      expect((await get()).body).toEqual({ dsn: ENV_DSN });
    });

    it("sin DSN conocido lo pide al CMS (como mucho una vez por minuto)", async () => {
      wpFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          integrations: { sentry_dsn: DSN, meta_pixel_id: "123" },
          brand: { name: "Tienda" },
        }),
      } as never);

      const { body } = await get();

      // Solo el DSN: nada del resto de la config del CMS.
      expect(body).toEqual({ dsn: DSN });
      expect(wpFetch).toHaveBeenCalledTimes(1);
    });

    it("con el DSN ya conocido, tras guardar en el panel el siguiente GET y el túnel ven el nuevo", async () => {
      const NEW_DSN = `https://${KEY}@o1.ingest.de.sentry.io/99`;
      const config = (dsn: string) =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ integrations: { sentry_dsn: dsn } }),
        }) as never;
      wpFetch.mockResolvedValueOnce(config(DSN));
      expect((await get()).body).toEqual({ dsn: DSN });
      // Ya conocido: más GET no vuelven a WordPress.
      await get();
      expect(wpFetch).toHaveBeenCalledTimes(1);

      // El operador guarda otro DSN: WordPress revalida `site-config`, que vacía la copia.
      wpFetch.mockResolvedValueOnce(config(NEW_DSN));
      clearSentryDsnCache();

      expect((await get()).body).toEqual({ dsn: NEW_DSN });
      expect(wpFetch).toHaveBeenCalledTimes(2);

      // El túnel sigue al nuevo: el envelope del viejo ya no se reenvía.
      const fetchSpy = stubUpstream();
      expect((await POST(request({ dsn: DSN }))).status).toBe(403);
      expect((await POST(request({ dsn: NEW_DSN }))).status).toBe(200);
      expect(fetchSpy.mock.calls[0][0]).toBe(
        "https://o1.ingest.de.sentry.io/api/99/envelope/",
      );
      expect(wpFetch).toHaveBeenCalledTimes(2);
    });

    it("un SENTRY_DSN autoalojado (http y puerto) se publica y el túnel reenvía a él", async () => {
      const SELF = "http://clave@sentry.interno:9000/2";
      vi.stubEnv("SENTRY_DSN", SELF);
      const fetchSpy = stubUpstream();

      expect((await get()).body).toEqual({ dsn: SELF });
      expect((await POST(request({ dsn: SELF }))).status).toBe(200);
      expect(fetchSpy.mock.calls[0][0]).toBe(
        "http://sentry.interno:9000/api/2/envelope/",
      );
    });

    it("un DSN del CMS que no es de sentry.io no se publica", async () => {
      applySiteSentryDsn(`https://${KEY}@intranet.example.com/1`);
      expect((await get()).body).toEqual({ dsn: "" });
    });

    it("no lee nada de la petición (ni cookies ni sesión)", () => {
      // La firma no recibe la petición: no puede tocar cookies, cabeceras ni sesión.
      expect(GET.length).toBe(0);
    });
  });
});
