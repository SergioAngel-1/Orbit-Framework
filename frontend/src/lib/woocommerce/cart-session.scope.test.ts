import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeFetch } from "@/lib/woocommerce/store-client";
import { after } from "next/server";
import { readCartToken, writeCartToken } from "@/lib/woocommerce/cart-cookie";
import { getSession } from "@/lib/auth/session";
import { runWithScope, scopeHeaders, scopedMetaKey } from "@/lib/hosts/scope-context";
import { getCartRequestAuth, syncAuthenticatedCart } from "./cart-session";

// ============================================================================
//  Datos de compra por ámbito (tiendas por host), lado BFF:
//    - en una tienda, el carrito abre su propio `Cart-Token` SIN JWT (si no, Woo
//      ligaría la sesión al usuario y compartiría el carrito con el principal);
//    - tras iniciar sesión en una tienda no se adopta el carrito de la cuenta;
//    - la cabecera de aislamiento va solo con tiendas por host y en un contexto de
//      cliente; los metas del cliente (favoritos, libreta) llevan clave por ámbito.
// ============================================================================

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/woocommerce/store-client", () => ({ storeFetch: vi.fn() }));
vi.mock("@/lib/woocommerce/cart-cookie", () => ({
  readCartToken: vi.fn(),
  writeCartToken: vi.fn(),
  clearCartToken: vi.fn(),
}));
vi.mock("@/lib/woocommerce/cart-destination", () => ({
  pushCartDestination: vi.fn(),
  readDestinationAddresses: vi.fn(),
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

const MAP = JSON.stringify({
  main: ["tienda.example"],
  scopes: { norte: { hosts: ["norte.tienda.example"], class: "store" } },
});

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue({ token: "jwt", userId: 7 } as never);
  vi.mocked(readCartToken).mockResolvedValue(null as never);
  vi.mocked(storeFetch).mockReset();
  vi.mocked(storeFetch).mockResolvedValue({
    data: { items: [] },
    cartToken: "invitado-tienda",
  } as never);
  vi.mocked(writeCartToken).mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("carrito por ámbito", () => {
  it("en el principal, con sesión y sin token, no se crea nada (como siempre)", async () => {
    const auth = await getCartRequestAuth();
    expect(auth).toEqual({ cartToken: null, authToken: "jwt", userId: "7" });
    expect(storeFetch).not.toHaveBeenCalled();
  });

  it("en una tienda, abre un Cart-Token de invitado sin JWT y lo guarda", async () => {
    const auth = await runWithScope("norte", () => getCartRequestAuth());
    expect(storeFetch).toHaveBeenCalledWith("/cart");
    expect(writeCartToken).toHaveBeenCalledWith("invitado-tienda");
    expect(auth).toEqual({
      cartToken: "invitado-tienda",
      authToken: "jwt",
      userId: "7",
    });
  });

  it("la lectura del carrito en una tienda no abre sesión en Woo", async () => {
    const auth = await runWithScope("norte", () =>
      getCartRequestAuth({ createScopedToken: false }),
    );
    expect(auth.cartToken).toBeNull();
    expect(storeFetch).not.toHaveBeenCalled();
  });

  it("tras iniciar sesión en una tienda no se adopta el carrito de la cuenta ni se descarta el de invitado", async () => {
    vi.mocked(readCartToken).mockResolvedValue("invitado-tienda" as never);
    await runWithScope("norte", () => syncAuthenticatedCart("jwt", 7));
    expect(after).not.toHaveBeenCalled();
    expect(storeFetch).not.toHaveBeenCalled();
    expect(writeCartToken).not.toHaveBeenCalled();
  });
});

describe("cabeceras y metas por ámbito", () => {
  it("sin tiendas por host, ninguna cabecera (tampoco dentro de un contexto)", () => {
    expect(runWithScope(null, () => scopeHeaders())).toEqual({});
  });

  it("con tiendas por host, aislamiento solo en un contexto de cliente", () => {
    vi.stubEnv("HWE_HOSTS", MAP);
    expect(scopeHeaders()).toEqual({});
    expect(runWithScope(null, () => scopeHeaders())).toEqual({
      "X-HWE-Scope-Isolation": "1",
    });
    expect(runWithScope("norte", () => scopeHeaders())).toEqual({
      "X-HWE-Scope": "norte",
      "X-HWE-Scope-Isolation": "1",
    });
  });

  it("los metas del cliente llevan clave por ámbito solo en una tienda", () => {
    expect(scopedMetaKey("hwe_wishlist")).toBe("hwe_wishlist");
    expect(runWithScope("norte", () => scopedMetaKey("hwe_wishlist"))).toBe(
      "hwe_wishlist__norte",
    );
  });
});
