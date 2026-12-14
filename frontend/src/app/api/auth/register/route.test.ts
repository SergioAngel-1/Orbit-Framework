import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGraphQL } from "@/lib/graphql-client";
import { logger } from "@/lib/observability/logger";
import { syncAuthenticatedCart } from "@/lib/woocommerce/cart-session";
import { claimGuestOrder } from "@/lib/checkout/guest-order-claim";
import { linkConsentReceipt } from "@/lib/analytics/consent-ledger";
import { POST } from "./route";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  POST /api/auth/register: el correo de verificación es opcional, pero que
//  falle no pasa en silencio.
//
//  Tras el alta, el BFF pedía el correo de verificación sin mirar la respuesta:
//  solo registraba un fallo de red, y WordPress contestaba 200 aunque `wp_mail()`
//  fallara. Ahora WordPress contesta 502 si el correo no sale; el registro NO se
//  rompe (la verificación es opcional y no bloquea la cuenta), pero queda
//  registrado para que un SMTP roto no pase desapercibido. Se envía en
//  `after()`: el alta responde sin esperar a WordPress ni al SMTP.
// ============================================================================

// `after()` solo existe dentro de una petición de Next: las tareas se guardan y
// el test las corre cuando le toca (el correo sale DESPUÉS de responder).
const afterTasks: Array<() => unknown> = [];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn((task: () => unknown) => {
    afterTasks.push(task);
  }),
}));
async function runAfterTasks() {
  for (const task of afterTasks.splice(0)) await task();
}

const cookieSet = vi.fn();
vi.mock("next/headers", () => ({ cookies: async () => ({ set: cookieSet }) }));
vi.mock("@/lib/api/guard", () => ({ guardMutation: vi.fn(async () => null) }));
vi.mock("@/lib/woocommerce/cart-session", () => ({
  syncAuthenticatedCart: vi.fn(async () => undefined),
}));
vi.mock("@/lib/checkout/guest-order-claim", () => ({
  claimGuestOrder: vi.fn(async () => "no_credential"),
}));
vi.mock("@/lib/analytics/consent-ledger", () => ({
  linkConsentReceipt: vi.fn(async () => undefined),
}));
vi.mock("@/lib/graphql-client", () => ({ fetchGraphQL: vi.fn() }));
vi.mock("@/lib/config", () => ({
  getSiteConfig: vi.fn(async () => ({
    auth: { phone_login_enabled: false },
    modules: {},
  })),
}));
vi.mock("@/lib/auth/jwt", () => ({ getTokenMaxAgeSeconds: () => 300 }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const request = () =>
  new Request("https://tienda.example/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: "ana",
      email: "ana@example.com",
      password: "una-clave-larga-1",
    }),
  });

function stubSendVerification(response: Response | Error) {
  const fetchMock = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
  return fetchMock;
}

/** Eventos `auth.register.send_verification_failed` registrados. */
const failedEvents = () =>
  vi
    .mocked(logger.warn)
    .mock.calls.map((call) => call[0] as { event?: string; status?: number })
    .filter((fields) => fields.event === "auth.register.send_verification_failed");

beforeEach(() => {
  afterTasks.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(fetchGraphQL).mockImplementation((async (query: string) =>
    query.includes("login")
      ? {
          login: {
            authToken: "AUTH",
            refreshToken: "REFRESH",
            user: { id: "u1", databaseId: 7, email: "ana@example.com" },
          },
        }
      : { registerUser: { user: { id: "u1" } } }) as never);
});

describe("sesión recién creada", () => {
  it("carga el carrito de la cuenta y liga el pedido de invitado de este navegador", async () => {
    stubSendVerification(Response.json({ ok: true }));

    await POST(request());

    expect(syncAuthenticatedCart).toHaveBeenCalledWith("AUTH");
    expect(claimGuestOrder).toHaveBeenCalledWith(7);
    expect(linkConsentReceipt).toHaveBeenCalledWith(expect.any(Request), 7);
  });

  it("carrito y pedido de invitado van a la vez, y la respuesta espera a los dos", async () => {
    stubSendVerification(Response.json({ ok: true }));
    let releaseCart!: () => void;
    vi.mocked(syncAuthenticatedCart).mockImplementationOnce(
      () => new Promise<void>((resolve) => (releaseCart = resolve)),
    );

    let done = false;
    const pending = POST(request()).then((res) => {
      done = true;
      return res;
    });
    await vi.waitFor(() => expect(claimGuestOrder).toHaveBeenCalledWith(7));
    expect(done).toBe(false);
    releaseCart();

    expect((await pending).status).toBe(201);
  });
});

describe("correo de verificación tras el registro", () => {
  it("si sale bien, el registro responde 201 y no deja ningún aviso", async () => {
    stubSendVerification(Response.json({ ok: true }));

    const res = await POST(request());
    await runAfterTasks();

    expect(res.status).toBe(201);
    expect(failedEvents()).toHaveLength(0);
  });

  it("si WordPress responde 502 (el correo no salió), el registro sigue y el fallo se registra", async () => {
    stubSendVerification(
      Response.json({ error: "No se pudo enviar el email." }, { status: 502 }),
    );

    const res = await POST(request());
    await runAfterTasks();

    expect(res.status).toBe(201);
    expect(cookieSet).toHaveBeenCalled(); // sesión iniciada igualmente
    expect(failedEvents()).toEqual([
      expect.objectContaining({
        event: "auth.register.send_verification_failed",
        status: 502,
      }),
    ]);
  });

  it("si falla la red hacia WordPress, el registro sigue y el fallo se registra", async () => {
    stubSendVerification(new TypeError("fetch failed"));

    const res = await POST(request());
    await runAfterTasks();

    expect(res.status).toBe(201);
    expect(failedEvents()).toHaveLength(1);
  });

  it("pide el correo con el token de la sesión recién creada", async () => {
    const fetchMock = stubSendVerification(Response.json({ ok: true }));

    await POST(request());
    await runAfterTasks();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/wp-json/hwe/v1/auth/send-verification");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer AUTH");
  });

  it("no hace esperar al alta: se encola en after() y no sale antes de responder", async () => {
    const fetchMock = stubSendVerification(Response.json({ ok: true }));

    const res = await POST(request());

    expect(res.status).toBe(201);
    expect(fetchMock).not.toHaveBeenCalled();
    await runAfterTasks();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
