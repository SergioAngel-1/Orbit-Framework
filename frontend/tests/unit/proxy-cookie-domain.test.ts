import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import { AUTH_COOKIE, REFRESH_COOKIE } from "@/lib/auth/constants";

// Registro del framework: el resultado no depende del de la instancia.
vi.mock("@/instance/registry", () => ({ instanceRegistry: { revalidationTags: [] } }));

// ============================================================================
//  El proxy renueva y retira la cookie de acceso con la MISMA política de cookies
//  que el BFF (`lib/security/cookie-policy.ts`).
//
//  Fallo que corrige: `authCookie()` y `response.cookies.delete()` no llevaban el
//  dominio de `COOKIE_DOMAIN`. Con la variable definida, cada renovación dejaba una
//  SEGUNDA cookie `hwe_at` solo del host junto a la del dominio, y el borrado no
//  alcanzaba la del dominio (el navegador la conservaba).
// ============================================================================

const ORIGIN = "https://tienda.example";

async function token(expiresIn: number): Promise<string> {
  const secret = new TextEncoder().encode("secreto-de-prueba-suficientemente-largo");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ data: { user: { id: "7" } } })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now - 3600)
    .setExpirationTime(now + expiresIn)
    .sign(secret);
}

async function request(path: string, cookies: string) {
  const { proxy } = await import("@/proxy");
  return proxy(
    new NextRequest(new URL(path, ORIGIN), { headers: { cookie: cookies } }),
  );
}

function lines(res: Response, name: string): string[] {
  return res.headers.getSetCookie().filter((line) => line.startsWith(`${name}=`));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("proxy y COOKIE_DOMAIN", () => {
  it("la cookie de acceso renovada lleva el dominio de la política", async () => {
    vi.stubEnv("COOKIE_DOMAIN", ".tienda.example");
    const fresh = await token(300);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: { refreshJwtAuthToken: { authToken: fresh } } }),
          ),
      ) as unknown as typeof fetch,
    );

    const res = await request(
      "/",
      `${AUTH_COOKIE}=${await token(-60)}; ${REFRESH_COOKIE}=r`,
    );

    const set = lines(res, AUTH_COOKIE);
    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/domain=\.?tienda\.example/i);
  });

  it("al retirar la cookie de acceso tras un fallo, el borrado lleva el dominio", async () => {
    vi.stubEnv("COOKIE_DOMAIN", ".tienda.example");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 502 })) as unknown as typeof fetch,
    );

    const res = await request(
      "/",
      `${AUTH_COOKIE}=${await token(-60)}; ${REFRESH_COOKIE}=r`,
    );

    const set = lines(res, AUTH_COOKIE);
    expect(set.length).toBeGreaterThan(0);
    expect(set.every((line) => /domain=\.?tienda\.example/i.test(line))).toBe(true);
  });
});
