import { beforeEach, describe, expect, it, vi } from "vitest";
import { storeFetch } from "@/lib/woocommerce/store-client";
import {
  readCartToken,
  writeCartToken,
  clearCartToken,
} from "@/lib/woocommerce/cart-cookie";
import {
  pushCartDestination,
  readDestinationAddresses,
} from "@/lib/woocommerce/cart-destination";
import { getSiteConfig } from "@/lib/config";
import { logger } from "@/lib/observability/logger";
import { syncAuthenticatedCart } from "./cart-session";

// Tras abrir sesión el carrito de la cuenta prevalece y, con el id de la cuenta y el módulo
// `shipping`, se le fija el destino de la dirección predeterminada.

// `after()` solo existe dentro de una petición de Next: las tareas se guardan y se corren a mano.
const afterTasks: Array<() => unknown> = [];
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn((task: () => unknown) => {
    afterTasks.push(task);
  }),
}));
async function runAfter() {
  for (const task of afterTasks.splice(0)) await task();
}

vi.mock("@/lib/config", () => ({ getSiteConfig: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/woocommerce/store-client", () => ({ storeFetch: vi.fn() }));
vi.mock("@/lib/woocommerce/cart-cookie", () => ({
  readCartToken: vi.fn(),
  writeCartToken: vi.fn(async () => undefined),
  clearCartToken: vi.fn(async () => undefined),
}));
vi.mock("@/lib/woocommerce/cart-destination", () => ({
  readDestinationAddresses: vi.fn(async () => null),
  pushCartDestination: vi.fn(async () => null),
}));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const CART = { items: [], items_count: 0, totals: {} };
const ADDRESSES = [{ id: "a1", city: "Bogotá", is_default: true }];

function moduleOn(on: boolean) {
  vi.mocked(getSiteConfig).mockResolvedValue({
    modules: { "abandoned-carts": on },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  afterTasks.length = 0;
  moduleOn(true);
  vi.mocked(readCartToken).mockResolvedValue("invitado" as never);
  vi.mocked(storeFetch).mockResolvedValue({
    data: CART,
    cartToken: "de-la-cuenta",
  } as never);
});

describe("syncAuthenticatedCart", () => {
  it("el carrito de la cuenta prevalece sobre el del navegador", async () => {
    await syncAuthenticatedCart("jwt");

    expect(storeFetch).toHaveBeenCalledWith("/cart", { authToken: "jwt" });
    expect(writeCartToken).toHaveBeenCalledWith("de-la-cuenta");
  });

  it("sin id de la cuenta (registro) no toca el destino", async () => {
    await syncAuthenticatedCart("jwt");

    expect(readDestinationAddresses).not.toHaveBeenCalled();
    expect(pushCartDestination).not.toHaveBeenCalled();
  });

  it("con el id de la cuenta le fija el destino y se queda con la cookie del carrito resultante", async () => {
    vi.mocked(readDestinationAddresses).mockResolvedValue(ADDRESSES as never);
    vi.mocked(pushCartDestination).mockResolvedValue({
      data: CART,
      cartToken: "con-destino",
    } as never);

    await syncAuthenticatedCart("jwt", 7);

    expect(readDestinationAddresses).toHaveBeenCalledWith(7);
    expect(pushCartDestination).toHaveBeenCalledWith(7, ADDRESSES, {
      cartToken: "de-la-cuenta",
      authToken: "jwt",
    });
    expect(writeCartToken).toHaveBeenCalledWith("con-destino");
  });

  it("lee la libreta a la vez que el carrito, no después", async () => {
    let releaseCart!: () => void;
    vi.mocked(storeFetch).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseCart = () =>
            resolve({ data: CART, cartToken: "de-la-cuenta" } as never);
        }),
    );
    vi.mocked(readDestinationAddresses).mockResolvedValue(ADDRESSES as never);

    const sync = syncAuthenticatedCart("jwt", 7);
    // El carrito sigue sin responder y la libreta ya se pidió.
    await vi.waitFor(() => expect(readDestinationAddresses).toHaveBeenCalledWith(7));
    releaseCart();
    await sync;

    expect(pushCartDestination).toHaveBeenCalledOnce();
  });

  it("sin libreta (módulo apagado o WordPress sin responder) no fija destino", async () => {
    vi.mocked(readDestinationAddresses).mockResolvedValue(null);

    await syncAuthenticatedCart("jwt", 7);

    expect(pushCartDestination).not.toHaveBeenCalled();
    expect(writeCartToken).toHaveBeenCalledWith("de-la-cuenta");
  });

  it("si el destino no se pudo fijar, conserva la cookie del carrito de la cuenta", async () => {
    vi.mocked(readDestinationAddresses).mockResolvedValue(ADDRESSES as never);
    vi.mocked(pushCartDestination).mockResolvedValue(null);

    await syncAuthenticatedCart("jwt", 7);

    expect(writeCartToken).toHaveBeenCalledWith("de-la-cuenta");
    expect(clearCartToken).not.toHaveBeenCalled();
  });

  it("nunca lanza: un fallo de WordPress solo se registra", async () => {
    vi.mocked(storeFetch).mockRejectedValue(new Error("502"));

    await expect(syncAuthenticatedCart("jwt", 7)).resolves.toBeUndefined();
  });
});

describe("carrito de invitado descartado (módulo `abandoned-carts`)", () => {
  const DISCARDED = ["/cart", { cartToken: "invitado", cartEvent: "discarded" }];

  it("se marca después de responder, con su token y sin el JWT", async () => {
    await syncAuthenticatedCart("jwt", 7);
    expect(storeFetch).toHaveBeenCalledTimes(1);

    await runAfter();
    expect(storeFetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(storeFetch).mock.calls[1]).toEqual(DISCARDED);
  });

  it("sin carrito de invitado no hay nada que marcar", async () => {
    vi.mocked(readCartToken).mockResolvedValue(null as never);

    await syncAuthenticatedCart("jwt", 7);
    await runAfter();

    expect(storeFetch).toHaveBeenCalledTimes(1);
  });

  it("con el módulo apagado no se envía", async () => {
    moduleOn(false);

    await syncAuthenticatedCart("jwt", 7);
    await runAfter();

    expect(storeFetch).toHaveBeenCalledTimes(1);
  });

  it("si la sincronización falla, el carrito de invitado sigue vivo: no se marca", async () => {
    vi.mocked(storeFetch).mockRejectedValue(new Error("502"));

    await syncAuthenticatedCart("jwt", 7);
    await runAfter();

    expect(storeFetch).toHaveBeenCalledTimes(1);
  });

  it("un fallo al marcar solo se registra", async () => {
    await syncAuthenticatedCart("jwt", 7);
    vi.mocked(storeFetch).mockRejectedValue(new Error("502"));

    await expect(runAfter()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "cart.discarded_signal.error" }),
      expect.any(String),
    );
  });
});
