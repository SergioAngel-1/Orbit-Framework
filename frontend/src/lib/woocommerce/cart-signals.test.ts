import { beforeEach, describe, expect, it, vi } from "vitest";
import { headers } from "next/headers";
import { getSiteConfig } from "@/lib/config";
import { logger } from "@/lib/observability/logger";
import { runWithScope } from "@/lib/hosts/scope-context";
import type { InstanceServerRegistry } from "@/lib/instance/types";
import { cartDevice, cartSignalHeaders } from "./cart-signals";

// ============================================================================
//  Señales del módulo `abandoned-carts`: lo que WordPress no ve de una mutación
//  del carrito. Medir nunca puede romper ni frenar el carrito.
// ============================================================================

const registry = vi.hoisted(() => ({ current: {} as InstanceServerRegistry }));

vi.mock("@/instance/registry.server", () => ({
  get instanceServerRegistry() {
    return registry.current;
  },
}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/lib/config", () => ({ getSiteConfig: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 15; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const DESKTOP =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function moduleOn(on: boolean) {
  vi.mocked(getSiteConfig).mockResolvedValue({
    modules: { "abandoned-carts": on },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  registry.current = {};
  vi.mocked(headers).mockResolvedValue(new Headers({ "user-agent": IPHONE }) as never);
  moduleOn(true);
});

describe("cartDevice", () => {
  it.each([
    [IPHONE, "mobile"],
    [ANDROID, "mobile"],
    [ANDROID_TABLET, "mobile"],
    [DESKTOP, "desktop"],
  ])("%s → %s", (ua, device) => {
    expect(cartDevice(ua)).toBe(device);
  });

  it("sin user-agent no inventa un dispositivo", () => {
    expect(cartDevice(null)).toBeNull();
    expect(cartDevice("  ")).toBeNull();
  });
});

describe("cartSignalHeaders", () => {
  it("manda el dispositivo y nunca el user-agent", async () => {
    expect(await cartSignalHeaders()).toEqual({ "X-HWE-Cart-Device": "mobile" });
  });

  it("con el módulo apagado no manda nada ni consulta el origen", async () => {
    moduleOn(false);
    const cartSource = vi.fn(() => ({ type: "utm" }));
    registry.current = { cartSource };

    expect(await cartSignalHeaders()).toEqual({});
    expect(cartSource).not.toHaveBeenCalled();
  });

  it("fuera de una petición del navegador no manda nada ni lee la config", async () => {
    vi.mocked(headers).mockRejectedValue(new Error("outside a request scope"));

    expect(await cartSignalHeaders()).toEqual({});
    expect(getSiteConfig).not.toHaveBeenCalled();
  });

  it("si la config falla, la mutación sale sin señales", async () => {
    vi.mocked(getSiteConfig).mockRejectedValue(new Error("caída"));

    expect(await cartSignalHeaders()).toEqual({});
  });
});

describe("tiendas por host", () => {
  beforeEach(() => {
    vi.stubEnv(
      "HWE_HOSTS",
      JSON.stringify({
        main: ["tienda.example"],
        scopes: {
          norte: { hosts: ["norte.tienda.example"], class: "store" },
          muda: {
            hosts: ["muda.tienda.example"],
            class: "store",
            measurement: false,
          },
          sur: { hosts: ["sur.tienda.example"], class: "closed" },
        },
      }),
    );
    return () => vi.unstubAllEnvs();
  });

  it("una tienda que puede medir lo confirma a WordPress", async () => {
    expect(await runWithScope("norte", () => cartSignalHeaders())).toEqual({
      "X-HWE-Cart-Measured": "1",
      "X-HWE-Cart-Device": "mobile",
    });
  });

  it.each(["muda", "sur", "desconocida"])(
    "«%s» no puede medir: ni señales ni consulta del origen",
    async (scope) => {
      const cartSource = vi.fn(() => ({ type: "utm" }));
      registry.current = { cartSource };

      expect(await runWithScope(scope, () => cartSignalHeaders())).toEqual({});
      expect(cartSource).not.toHaveBeenCalled();
    },
  );

  it("el sitio principal no manda la confirmación", async () => {
    expect(await cartSignalHeaders()).toEqual({ "X-HWE-Cart-Device": "mobile" });
  });
});

describe("origen de la instancia (`cartSource`)", () => {
  it("compone la cabecera con cada parte codificada", async () => {
    registry.current = {
      cartSource: (request) => {
        expect(request.get("user-agent")).toBe(IPHONE);
        return { type: "utm", source: "a;b", campaign: "otoño 25" };
      },
    };

    expect(await cartSignalHeaders()).toEqual({
      "X-HWE-Cart-Device": "mobile",
      "X-HWE-Cart-Source": "utm;a%3Bb;;oto%C3%B1o%2025",
    });
  });

  it("sin origen (o sin consentimiento, que decide la instancia) no hay cabecera", async () => {
    registry.current = { cartSource: async () => null };

    expect(await cartSignalHeaders()).toEqual({ "X-HWE-Cart-Device": "mobile" });
  });

  it("si lanza, se registra y el resto de señales sale igual", async () => {
    registry.current = {
      cartSource: () => {
        throw new Error("cookie rota");
      },
    };

    expect(await cartSignalHeaders()).toEqual({ "X-HWE-Cart-Device": "mobile" });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "instance.cart_source_failed" }),
      expect.any(String),
    );
  });
});
