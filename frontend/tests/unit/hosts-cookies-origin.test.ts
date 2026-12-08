import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import {
  cookieOptionsFor,
  expireAllSessionVariantHeaders,
  sessionCookieName,
  staleSessionVariantHeaders,
} from "@/lib/security/cookie-policy";
import { allowedOriginFor } from "@/lib/security/origin-policy";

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
    expect(staleSessionVariantHeaders(["hwe_at"], "store", env)).toEqual([]);
  });

  it("en un host cerrado las cookies de sesión llevan el prefijo __Host-", () => {
    expect(sessionCookieName("hwe_at", "closed", SHARED)).toBe("__Host-hwe_at");
    expect(sessionCookieName("hwe_at", "store", SHARED)).toBe("hwe_at");
    expect(sessionCookieName("hwe_at", "closed", { NODE_ENV: "production" })).toBe(
      "hwe_at",
    );
  });

  it("borrado doble: expira la variante que no se usa, o las dos al cerrar", () => {
    const stale = staleSessionVariantHeaders(["hwe_at"], "store", SHARED);
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatch(/^hwe_at=;.*Max-Age=0/);
    expect(stale[0]).not.toMatch(/Domain=/);
    const both = expireAllSessionVariantHeaders(["hwe_at"], SHARED);
    expect(both).toHaveLength(2);
    expect(both.filter((line) => /Domain=\.tienda\.example/.test(line))).toHaveLength(
      1,
    );
    expect(expireAllSessionVariantHeaders(["hwe_at"], { COOKIE_DOMAIN: ".x" })).toEqual(
      [],
    );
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

  it("en una tienda con sesión compartida, la renovación deja la del dominio y expira la del host", async () => {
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
      "https://norte.tienda.example/",
      `hwe_at=${await token(-60)}; hwe_rt=refresco`,
    );
    const auth = res.headers
      .getSetCookie()
      .filter((line) => line.startsWith("hwe_at="));
    expect(auth).toHaveLength(2);
    expect(auth.filter((line) => /domain=\.?tienda\.example/i.test(line))).toHaveLength(
      1,
    );
    expect(auth.some((line) => /^hwe_at=;/.test(line) && !/domain=/i.test(line))).toBe(
      true,
    );
  });
});

describe("rutas de auth con borrado doble", () => {
  const ROUTES = {
    login: "set",
    register: "set",
    "verify-2fa": "set",
    "change-password": "set",
    refresh: "set",
    logout: "clear",
    "logout-all": "clear",
  } as const;

  it.each(Object.entries(ROUTES))(
    "%s añade la migración de la sesión (%s)",
    (route, mode) => {
      const source = readFileSync(
        join(process.cwd(), "src/app/api/auth", route, "route.ts"),
        "utf8",
      );
      expect(source).toMatch(
        new RegExp(`appendSessionMigration\\([\\s\\S]*?"${mode}"`),
      );
    },
  );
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
