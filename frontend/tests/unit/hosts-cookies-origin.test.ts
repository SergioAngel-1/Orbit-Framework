import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import {
  cookieOptionsFor,
  deviceCookieName,
  sessionCookieName,
  staleSessionCookies,
} from "@/lib/security/cookie-policy";
import { allowedOriginFor } from "@/lib/security/origin-policy";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  Cookies, sesión y orígenes con tiendas por host (P3).
// ============================================================================

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    sur: { hosts: ["sur.tienda.example"], class: "closed" },
  },
});
const SHARED = {
  HWE_HOSTS: MAP,
  COOKIE_DOMAIN: ".tienda.example",
  NODE_ENV: "production",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("política de cookies", () => {
  it("sin mapa, la de siempre: COOKIE_DOMAIN en todas", () => {
    const env = { COOKIE_DOMAIN: ".tienda.example" };
    vi.stubEnv("COOKIE_DOMAIN", ".tienda.example");
    expect(cookieOptionsFor("device", "main", env).domain).toBe(".tienda.example");
    expect(cookieOptionsFor("session", "main", env).domain).toBe(".tienda.example");
  });

  it("con mapa: solo la sesión lleva dominio, y nunca en un host cerrado", () => {
    expect(cookieOptionsFor("session", "main", SHARED).domain).toBe(".tienda.example");
    expect(cookieOptionsFor("session", "store", SHARED).domain).toBe(".tienda.example");
    expect(cookieOptionsFor("session", "closed", SHARED).domain).toBeUndefined();
    // Carrito, CSRF, consentimiento, referido, pedido de invitado: siempre del host.
    for (const hostClass of ["main", "store", "closed"] as const) {
      expect(cookieOptionsFor("device", hostClass, SHARED).domain).toBeUndefined();
    }
  });

  it("con mapa y sin COOKIE_DOMAIN (la v1 por defecto): ninguna cookie lleva dominio", () => {
    const env = { HWE_HOSTS: MAP };
    expect(cookieOptionsFor("session", "store", env).domain).toBeUndefined();
    expect(sessionCookieName("hwe_at", "store", env)).toBe("hwe_at");
    expect(staleSessionCookies(["hwe_at"], "store", env)).toEqual([]);
  });

  it("cada modo de sesión tiene su nombre (nunca dos variantes con el mismo)", () => {
    expect(sessionCookieName("hwe_at", "closed", SHARED)).toBe("__Host-hwe_at");
    expect(sessionCookieName("hwe_at", "store", SHARED)).toBe("hwe_at_sh");
    expect(sessionCookieName("hwe_at", "main", SHARED)).toBe("hwe_at_sh");
    expect(sessionCookieName("hwe_at", "store", { NODE_ENV: "production" })).toBe(
      "hwe_at",
    );
    expect(deviceCookieName("hwe_cart", "closed", SHARED)).toBe("__Host-hwe_cart");
    expect(deviceCookieName("hwe_cart", "store", SHARED)).toBe("hwe_cart");
  });
});

async function token(expiresIn: number): Promise<string> {
  const secret = new TextEncoder().encode("secreto-de-prueba-suficientemente-largo");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ data: { user: { id: "7" } } })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now - 3600)
    .setExpirationTime(now + expiresIn)
    .sign(secret);
}

async function proxyGet(
  url: string,
  cookie: string,
  init: { method?: string; headers?: Record<string, string> } = {},
) {
  const { proxy } = await import("@/proxy");
  return proxy(
    new NextRequest(new URL(url), {
      method: init.method ?? "GET",
      headers: { cookie, ...(init.headers ?? {}) },
    }),
  );
}

describe("sesión en el proxy con tiendas por host", () => {
  it("en el host cerrado, la sesión del dominio padre no autentica (ni se intenta renovar)", async () => {
    for (const [key, value] of Object.entries(SHARED)) vi.stubEnv(key, value);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // El navegador manda al host cerrado las cookies del dominio padre: `hwe_at`/`hwe_rt`.
    await proxyGet(
      "https://sur.tienda.example/",
      `hwe_at=${await token(-60)}; hwe_rt=refresco`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("en el host cerrado, la sesión renovada es __Host- y sin dominio", async () => {
    for (const [key, value] of Object.entries(SHARED)) vi.stubEnv(key, value);
    const fresh = await token(300);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: { refreshJwtAuthToken: { authToken: fresh } } }),
          ),
      ),
    );
    const res = await proxyGet(
      "https://sur.tienda.example/",
      `__Host-hwe_at=${await token(-60)}; __Host-hwe_rt=refresco`,
    );
    const set = res.headers.getSetCookie();
    const auth = set.find((line) => line.startsWith("__Host-hwe_at="));
    expect(auth).toBeDefined();
    expect(auth).not.toMatch(/domain=/i);
    expect(set.some((line) => line.startsWith("hwe_at="))).toBe(false);
  });

  it("sesión compartida: la renovación deja la compartida y expira la de siempre, aunque luego se dejen más cookies", async () => {
    for (const [key, value] of Object.entries(SHARED)) vi.stubEnv(key, value);
    const fresh = await token(300);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: { refreshJwtAuthToken: { authToken: fresh } } }),
          ),
      ),
    );
    // Principal con `?ref=`: el proxy deja DESPUÉS la cookie de referido.
    const res = await proxyGet(
      "https://tienda.example/?ref=ABCD2345",
      `hwe_at_sh=${await token(-60)}; hwe_rt_sh=refresco`,
    );
    const lines = res.headers.getSetCookie();
    expect(lines.find((l) => l.startsWith("hwe_at_sh="))).toMatch(
      new RegExp(`^hwe_at_sh=${fresh}.*domain=\\.?tienda\\.example`, "i"),
    );
    const stale = lines.find((l) => l.startsWith("hwe_at="));
    expect(stale).toMatch(/^hwe_at=;/);
    expect(stale).not.toMatch(/domain=/i);
    // Next vuelve a parsear las cookies de la respuesta al fusionar y descarta `Max-Age=0`:
    // sin una caducidad explícita, el navegador la guardaría como cookie de sesión vacía.
    expect(stale).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    expect(lines.some((l) => l.startsWith("hwe_ref=ABCD2345"))).toBe(true);
  });
});

describe("migración a la sesión compartida con la fusión real de Next", () => {
  // Next fusiona `cookies().set` con las cabeceras de la respuesta guardando UNA cookie por
  // nombre: el borrado de la variante obsoleta solo sobrevive si se llama distinto.
  async function routeResponse(
    scope: string,
    route: (mutable: {
      set: (n: string, v: string, o: object) => void;
    }) => Promise<void>,
  ): Promise<string[]> {
    const { RequestCookies } = await import("next/dist/compiled/@edge-runtime/cookies");
    const { MutableRequestCookiesAdapter, appendMutableCookies } =
      await import("next/dist/server/web/spec-extension/adapters/request-cookies.js");
    const { NextResponse } = await import("next/server");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    const { expireStaleSessionCookies } = await import("@/lib/security/cookies");
    const mutable = MutableRequestCookiesAdapter.wrap(
      new RequestCookies(new Headers()),
    );
    const res = await runWithScope(scope, async () => {
      await route(mutable);
      return expireStaleSessionCookies(NextResponse.json({ ok: true }));
    });
    appendMutableCookies(res.headers, mutable);
    return res.headers.getSetCookie();
  }

  it("login: deja la sesión compartida y expira la de siempre (solo del host)", async () => {
    for (const [key, value] of Object.entries(SHARED)) vi.stubEnv(key, value);
    const { authCookieName, refreshCookieName } =
      await import("@/lib/auth/cookie-names");
    const { sessionCookieOptions, refreshCookieOptions } =
      await import("@/lib/security/cookies");
    const lines = await routeResponse("norte", async (mutable) => {
      mutable.set(authCookieName(), "JWT_NUEVO", sessionCookieOptions(300));
      mutable.set(refreshCookieName(), "RT_NUEVO", refreshCookieOptions(999));
    });
    const auth = lines.find((l) => l.startsWith("hwe_at_sh="));
    expect(auth).toMatch(/^hwe_at_sh=JWT_NUEVO;.*Domain=\.?tienda\.example/i);
    expect(lines.find((l) => l.startsWith("hwe_rt_sh="))).toMatch(/RT_NUEVO/);
    const stale = lines.find((l) => l.startsWith("hwe_at="));
    expect(stale).toMatch(/^hwe_at=;/);
    expect(stale).not.toMatch(/domain=/i);
    // Al fusionar, Next vuelve a parsear la respuesta y descarta `Max-Age=0`: hace falta un
    // `Expires` en el pasado o el navegador la guarda como cookie de sesión vacía.
    expect(stale).toMatch(/Expires=Thu, 01 Jan 1970/i);
    expect(lines.find((l) => l.startsWith("hwe_rt="))).toMatch(
      /Expires=Thu, 01 Jan 1970/i,
    );
  });

  it("logout: expira la compartida (con dominio) y la de siempre (sin dominio)", async () => {
    for (const [key, value] of Object.entries(SHARED)) vi.stubEnv(key, value);
    const { authCookieName } = await import("@/lib/auth/cookie-names");
    const { expiredCookieOptions } = await import("@/lib/security/cookies");
    const lines = await routeResponse("norte", async (mutable) => {
      mutable.set(authCookieName(), "", expiredCookieOptions("/", "session"));
    });
    expect(lines.find((l) => l.startsWith("hwe_at_sh="))).toMatch(
      /^hwe_at_sh=;.*Domain=/i,
    );
    expect(lines.find((l) => l.startsWith("hwe_at="))).toMatch(/^hwe_at=;/);
  });

  it("sin sesión compartida, una sola cookie de acceso, la de siempre", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const { authCookieName } = await import("@/lib/auth/cookie-names");
    const { sessionCookieOptions } = await import("@/lib/security/cookies");
    const lines = await routeResponse("norte", async (mutable) => {
      mutable.set(authCookieName(), "JWT", sessionCookieOptions(300));
    });
    expect(lines.filter((l) => l.startsWith("hwe_at"))).toEqual([
      expect.stringMatching(/^hwe_at=JWT;/),
    ]);
  });
});

describe("orígenes permitidos", () => {
  it("sin mapa, ALLOWED_ORIGIN", () => {
    expect(
      allowedOriginFor("norte.tienda.example", {
        ALLOWED_ORIGIN: "https://tienda.example",
      }),
    ).toBe("https://tienda.example");
  });

  it("con mapa, el origen del propio host; un host fuera del mapa, ninguno", () => {
    const env = { HWE_HOSTS: MAP, ALLOWED_ORIGIN: "https://tienda.example" };
    expect(allowedOriginFor("norte.tienda.example", env)).toBe(
      "https://norte.tienda.example",
    );
    expect(allowedOriginFor("tienda.example", env)).toBe("https://tienda.example");
    expect(allowedOriginFor("otro.example", env)).toBeNull();
  });

  it("el proxy acepta una escritura desde la propia tienda y la rechaza desde otra", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    vi.stubEnv("ALLOWED_ORIGIN", "https://tienda.example");
    const own = await proxyGet("https://norte.tienda.example/api/store/cart", "", {
      method: "POST",
      headers: { origin: "https://norte.tienda.example" },
    });
    expect(own.status).not.toBe(403);
    const fromMain = await proxyGet("https://norte.tienda.example/api/store/cart", "", {
      method: "POST",
      headers: { origin: "https://tienda.example" },
    });
    expect(fromMain.status).toBe(403);
  });

  it("assertAllowedOrigin hace lo mismo en el handler", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    vi.stubEnv("ALLOWED_ORIGIN", "https://tienda.example");
    const { assertAllowedOrigin } = await import("@/lib/security/origin");
    const req = (origin: string) =>
      new Request("https://norte.tienda.example/api/store/cart.0", {
        method: "POST",
        headers: { host: "norte.tienda.example", origin },
      });
    expect(assertAllowedOrigin(req("https://norte.tienda.example"))).toBe(true);
    expect(assertAllowedOrigin(req("https://sur.tienda.example"))).toBe(false);
  });

  it("la URL de retorno del pago: con mapa la comprueba la ruta contra el host", async () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    const { isAllowedReturnUrl } = await import("@/lib/validation/payments");
    expect(
      isAllowedReturnUrl(
        "https://norte.tienda.example/checkout/return",
        "https://norte.tienda.example",
      ),
    ).toBe(true);
    expect(
      isAllowedReturnUrl(
        "https://tienda.example/checkout/return",
        "https://norte.tienda.example",
      ),
    ).toBe(false);
  });
});
