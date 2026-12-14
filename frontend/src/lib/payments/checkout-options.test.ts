import { describe, it, expect } from "vitest";
import {
  enabledPaymentChoices,
  formatOrderItemsForMessage,
  isWhatsAppOnly,
  paymentChoiceFor,
  paymentMethodFor,
  shouldStartGatewayPayment,
} from "./checkout-options";

const payments = (
  over: Partial<{
    gateway_enabled: boolean;
    whatsapp_enabled: boolean;
    cash_enabled: boolean;
    whatsapp_only: boolean;
  }> = {},
) => ({
  payments: {
    gateway_enabled: over.gateway_enabled ?? true,
    whatsapp_enabled: over.whatsapp_enabled ?? false,
    cash_enabled: over.cash_enabled ?? false,
    whatsapp_only: over.whatsapp_only ?? false,
  },
});

describe("enabledPaymentChoices", () => {
  it("ofrece cada medio activo, en orden fijo", () => {
    expect(
      enabledPaymentChoices(payments({ whatsapp_enabled: true, cash_enabled: true })),
    ).toEqual(["online", "whatsapp", "cash"]);
  });

  it("WhatsApp es independiente: puede ir sin pago en línea", () => {
    expect(
      enabledPaymentChoices(
        payments({ gateway_enabled: false, whatsapp_enabled: true }),
      ),
    ).toEqual(["whatsapp"]);
  });

  it("con todo apagado queda el pago en línea", () => {
    expect(enabledPaymentChoices(payments({ gateway_enabled: false }))).toEqual([
      "online",
    ]);
  });
});

describe("isWhatsAppOnly («Únicamente pagos por WhatsApp»)", () => {
  it("solo vale con el link por WhatsApp activo y la subopción encendida", () => {
    expect(
      isWhatsAppOnly(payments({ whatsapp_enabled: true, whatsapp_only: true })),
    ).toBe(true);
    expect(
      isWhatsAppOnly(payments({ whatsapp_enabled: false, whatsapp_only: true })),
    ).toBe(false);
    expect(isWhatsAppOnly(payments({ whatsapp_enabled: true }))).toBe(false);
  });

  it("una config sin el campo (WordPress anterior) no activa el modo", () => {
    expect(isWhatsAppOnly({ payments: { whatsapp_enabled: true } as never })).toBe(
      false,
    );
  });

  it("con el modo encendido el checkout no ofrece ningún medio", () => {
    expect(
      enabledPaymentChoices(
        payments({ whatsapp_enabled: true, cash_enabled: true, whatsapp_only: true }),
      ),
    ).toEqual([]);
  });

  it("la subopción sin el link por WhatsApp no cambia los medios", () => {
    expect(
      enabledPaymentChoices(payments({ cash_enabled: true, whatsapp_only: true })),
    ).toEqual(["online", "cash"]);
  });
});

describe("paymentMethodFor / paymentChoiceFor / shouldStartGatewayPayment", () => {
  it("cada medio crea el pedido con su propio gateway, y vuelta", () => {
    expect(paymentMethodFor("online")).toBe("hwe_offline");
    expect(paymentMethodFor("whatsapp")).toBe("hwe_whatsapp_link");
    expect(paymentMethodFor("cash")).toBe("cod");
    expect(paymentChoiceFor("hwe_whatsapp_link")).toBe("whatsapp");
    expect(paymentChoiceFor("bacs")).toBeNull();
  });

  it("solo el pago en línea lleva a la pasarela", () => {
    expect(shouldStartGatewayPayment("online")).toBe(true);
    expect(shouldStartGatewayPayment("whatsapp")).toBe(false);
    expect(shouldStartGatewayPayment("cash")).toBe(false);
  });
});

describe("formatOrderItemsForMessage", () => {
  it("una línea por producto con su cantidad", () => {
    expect(
      formatOrderItemsForMessage([
        { name: "Producto A", quantity: 2 },
        { name: " Producto B ", quantity: 1 },
        { name: "", quantity: 1 },
      ]),
    ).toBe("• 2 × Producto A\n• 1 × Producto B");
  });

  it("los detalles de una línea van en la misma viñeta, sin los vacíos", () => {
    expect(
      formatOrderItemsForMessage([
        {
          name: "Caja personalizada",
          quantity: 1,
          details: ["Color: rojo", "Talla: M"],
        },
        { name: "Taller", quantity: 1, details: ["Modalidad: en línea", " "] },
      ]),
    ).toBe(
      "• 1 × Caja personalizada (Color: rojo; Talla: M)\n" +
        "• 1 × Taller (Modalidad: en línea)",
    );
  });

  it("con importe y enlace: «: importe» en la viñeta y el enlace en la línea siguiente", () => {
    expect(
      formatOrderItemsForMessage([
        {
          name: "Té verde",
          quantity: 2,
          details: ["Tamaño: 250 g"],
          amount: "$ 63.000",
          url: "https://tienda.example/products/te-verde",
        },
        { name: "Taza", quantity: 1, amount: "$ 20.000" },
      ]),
    ).toBe(
      "• 2 × Té verde (Tamaño: 250 g): $ 63.000\n" +
        "  https://tienda.example/products/te-verde\n" +
        "• 1 × Taza: $ 20.000",
    );
  });
});
