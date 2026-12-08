import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================================
//  Cookies del dispositivo en un host cerrado (revisión de L0-A): carrito, CSRF,
//  consentimiento y pedido de invitado llevan el prefijo `__Host-` (solo del host,
//  seguras); en el resto de hosts, su nombre de siempre.
// ============================================================================

const jar = new Map<string, { value: string; options?: unknown }>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name)!.value } : undefined,
    set: (name: string, value: string, options?: unknown) =>
      jar.set(name, { value, options }),
  }),
  headers: async () => new Headers({ host: "otro.example" }),
}));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: {
    norte: { hosts: ["norte.tienda.example"], class: "store" },
    sur: { hosts: ["sur.tienda.example"], class: "closed" },
  },
});

beforeEach(() => {
  jar.clear();
  vi.stubEnv("HWE_HOSTS", MAP);
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cookies del dispositivo por host", () => {
  it("el carrito del host cerrado se llama __Host-hwe_cart", async () => {
    const { writeCartToken, readCartToken } =
      await import("@/lib/woocommerce/cart-cookie");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    await runWithScope("sur", () => writeCartToken("tok-cerrado"));
    expect(jar.has("__Host-hwe_cart")).toBe(true);
    expect(jar.has("hwe_cart")).toBe(false);
    jar.set("hwe_cart", { value: "tok-de-otro" });
    expect(await runWithScope("sur", () => readCartToken())).toBe("tok-cerrado");
  });

  it("en una tienda normal, el nombre de siempre", async () => {
    const { writeCartToken } = await import("@/lib/woocommerce/cart-cookie");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    await runWithScope("norte", () => writeCartToken("tok"));
    expect(jar.has("hwe_cart")).toBe(true);
  });

  it("el CSRF del host cerrado también", async () => {
    const { issueCsrfToken } = await import("@/lib/security/csrf");
    const { runWithScope } = await import("@/lib/hosts/scope-context");
    vi.stubEnv("CSRF_SECRET", "secreto-csrf-de-prueba-suficientemente-largo");
    await runWithScope("sur", () => issueCsrfToken());
    expect([...jar.keys()]).toContain("__Host-hwe_csrf");
  });
});
