import { describe, expect, it } from "vitest";
import type { ErrorEvent, TransactionEvent } from "@sentry/core";
import {
  beforeBreadcrumb,
  beforeSend,
  beforeSendTransaction,
  scrubText,
  stripUrlQueryAndFragment,
} from "./sentry-privacy";

describe("sentry-privacy", () => {
  it("quita query string y fragmento de cualquier URL", () => {
    expect(
      stripUrlQueryAndFragment("https://tienda.example/checkout?token=abc#pago"),
    ).toBe("https://tienda.example/checkout");
    expect(stripUrlQueryAndFragment("/pedido/12?key=secreta")).toBe("/pedido/12");
    expect(stripUrlQueryAndFragment("/pedido/12")).toBe("/pedido/12");
  });

  it("redacta correos, teléfonos y valores tipo token en un texto", () => {
    const text =
      "Fallo al pagar para ana.perez@example.com con token=abc123456 y telefono 3001234567";

    expect(scrubText(text)).toBe(
      "Fallo al pagar para [correo] con token=[redactado] y telefono [numero]",
    );
  });

  it("limpia la URL de un texto pero conserva su ruta", () => {
    expect(
      scrubText("No se pudo cargar https://tienda.example/api/orders/9?key=xyz"),
    ).toBe("No se pudo cargar https://tienda.example/api/orders/9");
  });

  it("el evento pierde usuario, cookies, cabeceras y consultas", () => {
    const event = {
      message: "Error en /checkout?token=abc con ana@example.com",
      transaction: "/checkout?token=abc",
      user: { id: "42", email: "ana@example.com", ip_address: "1.2.3.4" },
      request: {
        url: "https://tienda.example/api/store/checkout?token=abc#x",
        query_string: "token=abc",
        cookies: { hwe_auth: "jwt" },
        headers: {
          Cookie: "hwe_auth=jwt",
          Authorization: "Bearer abc",
          "X-Forwarded-For": "1.2.3.4",
        },
        data: { email: "ana@example.com", note: "llamar al 3001234567" },
      },
      exception: {
        values: [{ type: "Error", value: "token=abc123456" }],
      },
    } as unknown as ErrorEvent;

    const clean = beforeSend(event);

    expect(clean.user).toBeUndefined();
    expect(clean.request?.url).toBe("https://tienda.example/api/store/checkout");
    expect(clean.request?.query_string).toBeUndefined();
    expect(clean.request?.cookies).toBeUndefined();
    expect(clean.request?.headers).toBeUndefined();
    expect(clean.request?.data).toEqual({
      email: "[correo]",
      note: "llamar al [numero]",
    });
    expect(clean.message).toBe("Error en /checkout con [correo]");
    expect(clean.transaction).toBe("/checkout");
    expect(clean.exception?.values?.[0]?.value).toBe("token=[redactado]");
  });

  it("las migas pierden la consulta en navegación y peticiones", () => {
    const navigation = beforeBreadcrumb({
      category: "navigation",
      data: { from: "/carrito?step=2", to: "/checkout?token=abc" },
    });
    const http = beforeBreadcrumb({
      category: "fetch",
      data: { url: "https://api.example/orders?key=xyz", method: "POST" },
    });
    const consoleCrumb = beforeBreadcrumb({
      category: "console",
      message: "usuario ana@example.com ha fallado",
    });

    expect(navigation?.data).toEqual({ from: "/carrito", to: "/checkout" });
    expect(http?.data).toEqual({
      url: "https://api.example/orders",
      method: "POST",
    });
    expect(consoleCrumb?.message).toBe("usuario [correo] ha fallado");
  });

  it("quita la consulta de rutas relativas dentro de un texto", () => {
    expect(scrubText("Fallo en /checkout/order-received/55?key=abc&x=1 al pagar")).toBe(
      "Fallo en /checkout/order-received/55 al pagar",
    );
    expect(scrubText('fetch("/api/orders/9#detalle") falló')).toBe(
      'fetch("/api/orders/9") falló',
    );
  });

  it("redacta tokens sin nombre: Bearer, JWT, clave de pedido y cadenas opacas", () => {
    expect(scrubText("Authorization: Bearer abcdefghijklmnop")).toBe(
      "Authorization: Bearer [redactado]",
    );
    expect(scrubText("cabecera Bearer abcdefghijklmnop")).toBe(
      "cabecera Bearer [redactado]",
    );
    expect(
      scrubText("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJh caducado"),
    ).toBe("jwt [redactado] caducado");
    expect(scrubText("pedido wc_order_AbC123xYz sin pagar")).toBe(
      "pedido [redactado] sin pagar",
    );
    expect(scrubText("clave sk_live_4eC39HqLyjWDarjtT1zdp7dc rechazada")).toBe(
      "clave [redactado] rechazada",
    );
    // Texto normal intacto.
    expect(scrubText("Cannot read properties of undefined (reading 'map')")).toBe(
      "Cannot read properties of undefined (reading 'map')",
    );
  });

  it("teléfonos: 7 o más dígitos seguidos; números cortos se quedan", () => {
    expect(scrubText("llamar al +573001234567 o al 6041234")).toBe(
      "llamar al +[numero] o al [numero]",
    );
    expect(scrubText("HTTP 500 en el paso 3 de 123456")).toBe(
      "HTTP 500 en el paso 3 de 123456",
    );
  });

  it("no toca los identificadores de traza (Sentry descartaría el evento)", () => {
    const traceId = "1234567890abcdef1234567890abcdef";
    const event = {
      contexts: {
        trace: { trace_id: traceId, span_id: "1234567890abcdef" },
        os: { name: "Linux" },
      },
    } as unknown as ErrorEvent;

    const clean = beforeSend(event);

    expect(clean.contexts?.trace).toEqual({
      trace_id: traceId,
      span_id: "1234567890abcdef",
    });
  });

  it("los marcos de la traza pierden la consulta de su fichero", () => {
    const event = {
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                {
                  filename: "https://tienda.example/_next/static/chunks/app.js?dpl=abc",
                  abs_path: "https://tienda.example/_next/static/chunks/app.js?dpl=abc",
                  vars: { password: "x" },
                },
              ],
            },
          },
        ],
      },
    } as unknown as ErrorEvent;

    const frame = beforeSend(event).exception!.values![0].stacktrace!.frames![0];

    expect(frame.filename).toBe("https://tienda.example/_next/static/chunks/app.js");
    expect(frame.abs_path).toBe("https://tienda.example/_next/static/chunks/app.js");
    expect(frame.vars).toBeUndefined();
  });

  it("las transacciones (si se activan las trazas) también se limpian", () => {
    const event = {
      type: "transaction",
      transaction: "/checkout?token=abc",
      user: { ip_address: "1.2.3.4" },
      request: {
        url: "https://tienda.example/checkout?token=abc",
        headers: { Cookie: "a=b" },
      },
      spans: [
        {
          description: "GET https://tienda.example/api/orders/9?key=xyz",
          data: { url: "https://tienda.example/api/orders/9?key=xyz" },
        },
      ],
    } as unknown as TransactionEvent;

    const clean = beforeSendTransaction(event);

    expect(clean.transaction).toBe("/checkout");
    expect(clean.user).toBeUndefined();
    expect(clean.request?.headers).toBeUndefined();
    expect(clean.spans?.[0].description).toBe(
      "GET https://tienda.example/api/orders/9",
    );
    expect(clean.spans?.[0].data).toEqual({
      url: "https://tienda.example/api/orders/9",
    });
  });

  describe("teléfonos con separadores", () => {
    it.each([
      ["300 123 4567", "llamar al 300 123 4567 hoy", "llamar al [numero] hoy"],
      ["(601) 555-1234", "fijo (601) 555-1234.", "fijo [numero]."],
      ["+57 300-123-4567", "móvil +57 300-123-4567", "móvil [numero]"],
      ["+57 300 123 4567", "tel: +57 300 123 4567", "tel: [numero]"],
      ["+573001234567", "tel +573001234567", "tel +[numero]"],
      ["300.123.4567", "contacto 300.123.4567", "contacto [numero]"],
      ["555-1234", "extensión 555-1234", "extensión [numero]"],
    ])("redacta %s", (_label, input, expected) => {
      expect(scrubText(input)).toBe(expected);
    });

    it.each([
      ["fecha ISO", "pedido del 2026-11-23 sin pagar"],
      ["fecha ISO con hora", "falló a las 2026-11-23T10:15:00Z"],
      ["fecha con barras", "vence el 2026/11/23"],
      ["versión", "SDK 10.76.2 en Next 16.0.1"],
      ["números cortos", "HTTP 500 en el paso 3 de 12, código 404"],
      ["hora", "a las 10:15:00"],
    ])("no toca: %s", (_label, input) => {
      expect(scrubText(input)).toBe(input);
    });

    it.each([
      ["id de traza", "traza 1234abcd5678ef901234abcd5678ef90"],
      ["UUID", "pedido 550e8400-e29b-41d4-a716-446655440000"],
    ])(
      "la regla de teléfonos no parte un %s (en texto libre lo tapa entero la de tokens)",
      (_label, input) => {
        const out = scrubText(input);
        expect(out).not.toMatch(/\[numero\]/);
        expect(out.split(" ")).toHaveLength(2);
      },
    );

    it("los campos de traza del evento siguen intactos aunque tengan dígitos", () => {
      const ids = {
        trace_id: "3001234567abcdef3001234567abcdef",
        span_id: "300123456789abcd",
      };
      const event = { contexts: { trace: { ...ids } } } as unknown as ErrorEvent;
      expect(beforeSend(event).contexts?.trace).toEqual(ids);
    });
  });

  describe("profundidad máxima", () => {
    it("lo que pasa del tope se aplana a texto y se limpia, no sale crudo", () => {
      let deep: Record<string, unknown> = {
        email: "ana@example.com",
        phone: "300 123 4567",
        url: "/checkout?token=abc",
      };
      for (let i = 0; i < 12; i++) deep = { nivel: deep };
      const event = { extra: { datos: deep } } as unknown as ErrorEvent;

      const text = JSON.stringify(beforeSend(event).extra);

      expect(text).not.toContain("ana@example.com");
      expect(text).not.toContain("123 4567");
      expect(text).not.toContain("token=abc");
      expect(text).toContain("[correo]");
    });

    it("un ciclo pasado el tope no rompe el filtro", () => {
      const cyclic: Record<string, unknown> = { email: "ana@example.com" };
      cyclic.self = cyclic;
      let deep: Record<string, unknown> = cyclic;
      for (let i = 0; i < 8; i++) deep = { nivel: deep };
      const event = { extra: { datos: deep } } as unknown as ErrorEvent;

      const text = JSON.stringify(beforeSend(event).extra);
      expect(text).not.toContain("ana@example.com");
    });
  });

  it("un teléfono o documento guardado como número se redacta; otros números no", () => {
    const event = {
      extra: {
        phone: 3001234567,
        documento: 1020304050,
        timestamp: 1795445058419,
        total: 12,
      },
      contexts: { device: { memory_size: 8589934592 } },
    } as unknown as ErrorEvent;

    const clean = beforeSend(event);

    expect(clean.extra).toEqual({
      phone: "[numero]",
      documento: "[numero]",
      timestamp: 1795445058419,
      total: 12,
    });
    expect(clean.contexts?.device).toEqual({ memory_size: 8589934592 });
  });
});
