import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api/guard";
import { getSession } from "@/lib/auth/session";
import { getSiteConfig } from "@/lib/config";
import { logger } from "@/lib/observability/logger";
import { measurementAllowed } from "@/lib/hosts/measurement";
import { readCartToken, writeCartToken } from "@/lib/woocommerce/cart-cookie";
import { storeFetch } from "@/lib/woocommerce/store-client";
import { POST } from "./route";

// POST /api/store/checkout/started: anota que se abrió el checkout. Es medición: nada de lo que
// falle aquí puede verse en la compra.

vi.mock("@/lib/api/guard", () => ({ guardMutation: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/hosts/measurement", () => ({ measurementAllowed: vi.fn(() => true) }));
vi.mock("@/lib/config", () => ({ getSiteConfig: vi.fn() }));
vi.mock("@/lib/woocommerce/store-client", () => ({ storeFetch: vi.fn() }));
vi.mock("@/lib/woocommerce/cart-cookie", () => ({
  readCartToken: vi.fn(),
  writeCartToken: vi.fn(),
  clearCartToken: vi.fn(),
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const request = () =>
  new Request("https://tienda.example/api/store/checkout/started", { method: "POST" });

function moduleOn(on: boolean) {
  vi.mocked(getSiteConfig).mockResolvedValue({
    modules: { "abandoned-carts": on },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  moduleOn(true);
  vi.mocked(guardMutation).mockResolvedValue(null);
  vi.mocked(getSession).mockResolvedValue(null);
  vi.mocked(readCartToken).mockResolvedValue("invitado" as never);
  vi.mocked(storeFetch).mockResolvedValue({ data: {}, cartToken: "otro" } as never);
});

describe("POST /api/store/checkout/started", () => {
  it("lo anota con una lectura del carrito y responde 204 sin tocar la cookie", async () => {
    const res = await POST(request());

    expect(res.status).toBe(204);
    expect(storeFetch).toHaveBeenCalledExactlyOnceWith("/cart", {
      cartToken: "invitado",
      authToken: undefined,
      cartEvent: "checkout",
    });
    expect(writeCartToken).not.toHaveBeenCalled();
  });

  it("con sesión, el carrito es el de la cuenta", async () => {
    vi.mocked(getSession).mockResolvedValue({ token: "jwt", userId: "7" } as never);

    await POST(request());

    expect(storeFetch).toHaveBeenCalledWith(
      "/cart",
      expect.objectContaining({ authToken: "jwt" }),
    );
  });

  it("sin cookie de carrito responde 204 y no llama a WordPress", async () => {
    vi.mocked(readCartToken).mockResolvedValue(null as never);

    expect((await POST(request())).status).toBe(204);
    expect(storeFetch).not.toHaveBeenCalled();
  });

  it("un fallo de WordPress no se ve: 204 y al log", async () => {
    vi.mocked(storeFetch).mockRejectedValue(new Error("502"));

    expect((await POST(request())).status).toBe(204);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "checkout.started_signal.error" }),
      expect.any(String),
    );
  });

  it("en una tienda que no puede medir responde 204 y no toca el carrito", async () => {
    vi.mocked(measurementAllowed).mockReturnValueOnce(false);

    expect((await POST(request())).status).toBe(204);
    expect(readCartToken).not.toHaveBeenCalled();
    expect(storeFetch).not.toHaveBeenCalled();
  });

  it("con el módulo apagado, 404 sin tocar el carrito", async () => {
    moduleOn(false);

    expect((await POST(request())).status).toBe(404);
    expect(readCartToken).not.toHaveBeenCalled();
    expect(storeFetch).not.toHaveBeenCalled();
  });

  it("pasa por `guardMutation`", async () => {
    vi.mocked(guardMutation).mockResolvedValue(
      NextResponse.json({ error: "no" }, { status: 403 }),
    );

    expect((await POST(request())).status).toBe(403);
    expect(storeFetch).not.toHaveBeenCalled();
  });
});
