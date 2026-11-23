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
});
