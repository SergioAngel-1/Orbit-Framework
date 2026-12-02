import { describe, expect, it } from "vitest";
import {
  ORDER_TRACKING_META,
  effectiveTrackingPermissions,
  isValidFbCookie,
  optOutDefaultEnabled,
  orderTrackingMetaData,
  readOrderTracking,
  serverTrackingPermission,
} from "./order-tracking";

const FBP = "fb.1.1727440000000.1234567890";
const FBC = "fb.1.1727440000000.IwAR2abc-DEF_123";

describe("isValidFbCookie", () => {
  it("acepta la forma que escribe el píxel", () => {
    expect(isValidFbCookie(FBP)).toBe(true);
    expect(isValidFbCookie(FBC)).toBe(true);
  });

  it("rechaza cualquier otra cosa", () => {
    expect(isValidFbCookie(undefined)).toBe(false);
    expect(isValidFbCookie("")).toBe(false);
    expect(isValidFbCookie("hola")).toBe(false);
    expect(isValidFbCookie("fb.1.abc.x")).toBe(false);
    expect(isValidFbCookie(`fb.1.1.${"x".repeat(600)}`)).toBe(false);
  });
});

describe("orderTrackingMetaData", () => {
  it("sin consentimiento solo deja constancia de que no se aceptó", () => {
    expect(
      orderTrackingMetaData({
        consent: false,
        fbp: FBP,
        ip: "1.2.3.4",
        userAgent: "UA",
      }),
    ).toEqual([{ key: ORDER_TRACKING_META.consent, value: "declined" }]);
  });

  it("con consentimiento guarda cookies, IP, navegador y URL de gracias", () => {
    expect(
      orderTrackingMetaData({
        consent: true,
        fbp: FBP,
        fbc: FBC,
        ip: "181.50.1.2",
        userAgent: "Mozilla/5.0",
        sourceUrl: "https://tienda.example/en/checkout/return?ref=9",
      }),
    ).toEqual([
      { key: ORDER_TRACKING_META.consent, value: "accepted" },
      { key: ORDER_TRACKING_META.fbp, value: FBP },
      { key: ORDER_TRACKING_META.fbc, value: FBC },
      { key: ORDER_TRACKING_META.ip, value: "181.50.1.2" },
      { key: ORDER_TRACKING_META.userAgent, value: "Mozilla/5.0" },
      {
        key: ORDER_TRACKING_META.sourceUrl,
        value: "https://tienda.example/en/checkout/return?ref=9",
      },
    ]);
  });

  it("omite lo que falta o no vale (IP desconocida, cookie mal formada)", () => {
    expect(
      orderTrackingMetaData({ consent: true, fbp: "basura", ip: "unknown" }),
    ).toEqual([{ key: ORDER_TRACKING_META.consent, value: "accepted" }]);
  });
});

describe("readOrderTracking", () => {
  it("lee lo guardado", () => {
    const meta = orderTrackingMetaData({ consent: true, fbp: FBP, ip: "1.2.3.4" });
    expect(readOrderTracking(meta)).toEqual({
      consent: true,
      fbp: FBP,
      fbc: undefined,
      ip: "1.2.3.4",
      userAgent: undefined,
      sourceUrl: undefined,
    });
  });

  it("guarda y lee el comprobante del dispositivo, solo si es un comprobante", () => {
    const receipt = "3f2b8c1e-9a4d-4c7e-8b1a-2d3e4f5a6b7c";
    const meta = orderTrackingMetaData({ consent: true, consentReceipt: receipt });
    expect(readOrderTracking(meta).consentReceipt).toBe(receipt);
    expect(orderTrackingMetaData({ consent: true, consentReceipt: "basura" })).toEqual([
      { key: ORDER_TRACKING_META.consent, value: "accepted" },
    ]);
    expect(orderTrackingMetaData({ consent: false, consentReceipt: receipt })).toEqual([
      { key: ORDER_TRACKING_META.consent, value: "declined" },
    ]);
  });

  it("un pedido sin constancia (anterior a esto) cuenta como sin consentimiento", () => {
    expect(readOrderTracking([]).consent).toBe(false);
    expect(readOrderTracking(undefined).consent).toBe(false);
  });
});

// ============================================================================
//  Permiso de medición por servicio de servidor (campo nuevo, opcional).
// ============================================================================

const RECEIPT = "3f2b8c1e-9a4d-4c7e-8b1a-2d3e4f5a6b7c";

/** Entradas del meta como objeto {clave: valor}, para comprobar la escritura. */
const asMap = (entries: { key: string; value: string }[]) =>
  Object.fromEntries(entries.map((e) => [e.key, e.value]));

describe("optOutDefaultEnabled", () => {
  it("apagado por defecto (opt-in estricto)", () => {
    expect(optOutDefaultEnabled({})).toBe(false);
    expect(optOutDefaultEnabled({ HWE_TRACKING_OPT_OUT_DEFAULT: "" })).toBe(false);
    expect(optOutDefaultEnabled({ HWE_TRACKING_OPT_OUT_DEFAULT: "false" })).toBe(false);
  });

  it("se enciende con un valor afirmativo", () => {
    for (const v of ["1", "true", "TRUE", "yes", "on"]) {
      expect(optOutDefaultEnabled({ HWE_TRACKING_OPT_OUT_DEFAULT: v })).toBe(true);
    }
  });
});

describe("effectiveTrackingPermissions / serverTrackingPermission", () => {
  it("sin el campo nuevo, deriva del consentimiento (accepted → meta: opt_in)", () => {
    expect(effectiveTrackingPermissions({ consent: true }, false)).toEqual({
      meta: "opt_in",
    });
    expect(effectiveTrackingPermissions({ consent: false }, false)).toEqual({});
    expect(serverTrackingPermission({ consent: true }, "meta", false)).toBe("opt_in");
    expect(serverTrackingPermission({ consent: false }, "meta", false)).toBeNull();
  });

  it("opt_out_default solo se honra con el interruptor del servidor encendido", () => {
    const ctx = { consent: false, permissions: { meta: "opt_out_default" } } as const;
    expect(serverTrackingPermission(ctx, "meta", false)).toBeNull();
    expect(serverTrackingPermission(ctx, "meta", true)).toBe("opt_out_default");
  });

  it("opt_in no depende del interruptor", () => {
    const ctx = { consent: false, permissions: { meta: "opt_in" } } as const;
    expect(serverTrackingPermission(ctx, "meta", false)).toBe("opt_in");
  });

  it("un permiso explícito vacío no deriva del consentimiento", () => {
    expect(
      effectiveTrackingPermissions({ consent: true, permissions: {} }, true),
    ).toEqual({});
  });
});

describe("orderTrackingMetaData con permiso por servicio", () => {
  it("escribe el meta nuevo y guarda cookies, IP y UA con opt_in", () => {
    const meta = asMap(
      orderTrackingMetaData(
        {
          consent: true,
          permissions: { meta: "opt_in" },
          fbp: FBP,
          ip: "181.50.1.2",
          userAgent: "Mozilla/5.0",
        },
        false,
      ),
    );
    expect(meta[ORDER_TRACKING_META.consent]).toBe("accepted");
    expect(meta[ORDER_TRACKING_META.permissions]).toBe('{"meta":"opt_in"}');
    expect(meta[ORDER_TRACKING_META.fbp]).toBe(FBP);
    expect(meta[ORDER_TRACKING_META.ip]).toBe("181.50.1.2");
    expect(meta[ORDER_TRACKING_META.userAgent]).toBe("Mozilla/5.0");
  });

  it("opt_out_default (interruptor on) y sin aceptación general: declined pero con datos", () => {
    const meta = asMap(
      orderTrackingMetaData(
        {
          consent: false,
          permissions: { meta: "opt_out_default" },
          fbp: FBP,
          ip: "181.50.1.2",
          userAgent: "Mozilla/5.0",
          consentReceipt: RECEIPT,
        },
        true,
      ),
    );
    expect(meta[ORDER_TRACKING_META.consent]).toBe("declined");
    expect(meta[ORDER_TRACKING_META.permissions]).toBe('{"meta":"opt_out_default"}');
    expect(meta[ORDER_TRACKING_META.fbp]).toBe(FBP);
    expect(meta[ORDER_TRACKING_META.consentReceipt]).toBe(RECEIPT);
  });

  it("opt_out_default con el interruptor apagado: sin permiso, solo declined", () => {
    const meta = asMap(
      orderTrackingMetaData(
        {
          consent: false,
          permissions: { meta: "opt_out_default" },
          fbp: FBP,
          ip: "181.50.1.2",
        },
        false,
      ),
    );
    expect(meta).toEqual({ [ORDER_TRACKING_META.consent]: "declined" });
  });

  it("ida y vuelta del permiso nuevo", () => {
    const meta = orderTrackingMetaData(
      { consent: true, permissions: { meta: "opt_out_default" } },
      true,
    );
    expect(readOrderTracking(meta).permissions).toEqual({ meta: "opt_out_default" });
    expect(serverTrackingPermission(readOrderTracking(meta), "meta", true)).toBe(
      "opt_out_default",
    );
  });
});

describe("readOrderTracking del permiso", () => {
  it("sin el meta nuevo (pedido antiguo) no fija permisos: se derivan del consent", () => {
    const accepted = readOrderTracking([
      { key: ORDER_TRACKING_META.consent, value: "accepted" },
    ]);
    expect(accepted.permissions).toBeUndefined();
    expect(serverTrackingPermission(accepted, "meta", false)).toBe("opt_in");

    const declined = readOrderTracking([
      { key: ORDER_TRACKING_META.consent, value: "declined" },
    ]);
    expect(serverTrackingPermission(declined, "meta", false)).toBeNull();
  });

  it("un valor corrupto o un servicio desconocido = sin permiso (no deriva del consent)", () => {
    const corrupt = readOrderTracking([
      { key: ORDER_TRACKING_META.consent, value: "accepted" },
      { key: ORDER_TRACKING_META.permissions, value: "no-es-json" },
    ]);
    expect(corrupt.permissions).toEqual({});
    expect(serverTrackingPermission(corrupt, "meta", true)).toBeNull();

    const unknownBasis = readOrderTracking([
      { key: ORDER_TRACKING_META.consent, value: "accepted" },
      { key: ORDER_TRACKING_META.permissions, value: '{"meta":"raro"}' },
    ]);
    expect(serverTrackingPermission(unknownBasis, "meta", true)).toBeNull();

    const unknownService = readOrderTracking([
      { key: ORDER_TRACKING_META.consent, value: "declined" },
      { key: ORDER_TRACKING_META.permissions, value: '{"ga4":"opt_in"}' },
    ]);
    expect(unknownService.permissions).toEqual({});
  });
});

describe("compatibilidad: sin campos nuevos, idéntico a hoy", () => {
  it("orderTrackingMetaData sin permissions no escribe el meta nuevo ni cambia nada", () => {
    const sinArg = orderTrackingMetaData({
      consent: true,
      fbp: FBP,
      fbc: FBC,
      ip: "181.50.1.2",
      userAgent: "Mozilla/5.0",
    });
    // Un segundo argumento (interruptor) no cambia nada cuando no hay permissions.
    const conArg = orderTrackingMetaData(
      { consent: true, fbp: FBP, fbc: FBC, ip: "181.50.1.2", userAgent: "Mozilla/5.0" },
      true,
    );
    const esperado = [
      { key: ORDER_TRACKING_META.consent, value: "accepted" },
      { key: ORDER_TRACKING_META.fbp, value: FBP },
      { key: ORDER_TRACKING_META.fbc, value: FBC },
      { key: ORDER_TRACKING_META.ip, value: "181.50.1.2" },
      { key: ORDER_TRACKING_META.userAgent, value: "Mozilla/5.0" },
    ];
    expect(sinArg).toEqual(esperado);
    expect(conArg).toEqual(esperado);
    expect(sinArg.some((e) => e.key === ORDER_TRACKING_META.permissions)).toBe(false);
  });
});
