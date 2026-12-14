import { describe, expect, it } from "vitest";
import { formatStoreAmount } from "@/lib/format";
import type { StoreCart, StoreCartItem } from "@/types/woocommerce";
import {
  buildWhatsAppOrder,
  buildWhatsAppOrderMessage,
  permalinkSlug,
  type WhatsAppOrderTexts,
} from "./whatsapp-order";

const TEXTS: WhatsAppOrderTexts = {
  greeting: "Hola, quiero hacer este pedido:",
  total: "Total",
  closing: "¡Gracias!",
};

function item(over: Partial<StoreCartItem> = {}): StoreCartItem {
  return {
    key: "k1",
    id: 1,
    quantity: 1,
    name: "Producto",
    short_description: "",
    permalink: "https://wp.example/product/producto/",
    images: [],
    prices: {
      price: "3150000",
      regular_price: "3150000",
      sale_price: "3150000",
      currency_code: "COP",
      currency_minor_unit: 2,
    },
    totals: { line_subtotal: "3150000", line_total: "3150000" },
    ...over,
  };
}

function cart(
  items: StoreCartItem[],
  total = "6300000",
): Pick<StoreCart, "items" | "totals"> {
  return {
    items,
    totals: {
      total_price: total,
      currency_code: "COP",
      currency_minor_unit: 2,
    } as StoreCart["totals"],
  };
}

const config = (whatsapp = "+57 300 123 4567", greeting = "") => ({
  social: { whatsapp },
  payments: { whatsapp_only_greeting: greeting },
});

const money = (minor: string) => formatStoreAmount(minor, 2, "COP", "es");

describe("buildWhatsAppOrderMessage", () => {
  it("saludo, líneas con cantidad, detalles, importe y enlace, total y cierre", () => {
    const message = buildWhatsAppOrderMessage({
      cart: cart([
        item({
          quantity: 2,
          name: "Té de manzanilla",
          item_data: [
            { name: "Tamaño", value: "250 g" },
            { name: "hwe_item_size", value: "250", hidden: true },
          ],
          totals: { line_subtotal: "6300000", line_total: "6300000" },
        }),
      ]),
      config: config(),
      texts: TEXTS,
      locale: "es",
      productUrl: () => "https://tienda.example/products/te-de-manzanilla",
    });

    expect(message).toBe(
      [
        "Hola, quiero hacer este pedido:",
        "",
        `• 2 × Té de manzanilla (Tamaño: 250 g): ${money("6300000")}`,
        "  https://tienda.example/products/te-de-manzanilla",
        "",
        `Total: ${money("6300000")}`,
        "",
        "¡Gracias!",
      ].join("\n"),
    );
  });

  it("importes en unidades menores con la moneda del carrito", () => {
    const message = buildWhatsAppOrderMessage({
      cart: cart([item()], "3150000"),
      config: config(),
      texts: TEXTS,
      locale: "es",
    });

    // 3150000 céntimos de COP = 31.500 pesos.
    expect(message).toContain("31.500");
    expect(message).not.toContain("3.150.000");
  });

  it("formatAmount (opcional) sustituye al formato de importes por defecto", () => {
    const calls: Array<[string, number, string, string]> = [];
    const message = buildWhatsAppOrderMessage({
      cart: cart([item()], "3150000"),
      config: config(),
      texts: TEXTS,
      locale: "es",
      formatAmount: (minor, minorUnit, currency, locale) => {
        calls.push([minor, minorUnit, currency, locale]);
        return `$ ${Number(minor) / 10 ** minorUnit}`;
      },
    });

    expect(message).toContain("Total: $ 31500");
    expect(message).not.toContain("COP");
    // Las mismas unidades menores que recibe `formatStoreAmount`, con la moneda del carrito.
    expect(calls).toContainEqual(["3150000", 2, "COP", "es"]);
  });

  it("el saludo de la config sustituye al de los textos", () => {
    const message = buildWhatsAppOrderMessage({
      cart: cart([item()]),
      config: config("+57 300", "  Buenas, mi pedido:  "),
      texts: TEXTS,
      locale: "es",
    });

    expect(message?.startsWith("Buenas, mi pedido:\n")).toBe(true);
  });

  it("limpia el HTML de nombres y detalles y omite el enlace que no se resuelve", () => {
    const message = buildWhatsAppOrderMessage({
      cart: cart([
        item({
          name: "Caf&eacute; <b>molido</b>",
          item_data: [{ name: "Molienda", value: "fina", display: "<p>Fina</p>" }],
        }),
      ]),
      config: config(),
      texts: TEXTS,
      locale: "es",
      productUrl: () => null,
    });

    expect(message).toContain(
      `• 1 × Café molido (Molienda: Fina): ${money("3150000")}`,
    );
    expect(message).not.toContain("https://");
  });

  it("carrito vacío → null", () => {
    expect(
      buildWhatsAppOrderMessage({
        cart: cart([]),
        config: config(),
        texts: TEXTS,
        locale: "es",
      }),
    ).toBeNull();
  });
});

describe("buildWhatsAppOrder", () => {
  it("URL wa.me con solo dígitos (acepta + y espacios) y el texto codificado", () => {
    const order = buildWhatsAppOrder({
      cart: cart([item({ name: "Té & café" })]),
      config: config("+57 300 123 4567"),
      texts: TEXTS,
      locale: "es",
    });

    expect(order).not.toBeNull();
    const url = new URL(order!.url);
    expect(url.origin + url.pathname).toBe("https://wa.me/573001234567");
    expect(order!.url).toContain("%C3%A9"); // «é» codificada
    expect(order!.url).toContain("%26"); // «&» no rompe la query
    expect(url.searchParams.get("text")).toBe(order!.message);
  });

  it("número vacío → null (el modo no es operativo)", () => {
    expect(
      buildWhatsAppOrder({
        cart: cart([item()]),
        config: config("  "),
        texts: TEXTS,
        locale: "es",
      }),
    ).toBeNull();
  });

  it("carrito vacío → null", () => {
    expect(
      buildWhatsAppOrder({
        cart: cart([]),
        config: config(),
        texts: TEXTS,
        locale: "es",
      }),
    ).toBeNull();
  });
});

describe("permalinkSlug", () => {
  it("el último segmento del permalink de WooCommerce", () => {
    expect(permalinkSlug("https://wp.example/product/te-verde/")).toBe("te-verde");
    expect(permalinkSlug("https://wp.example/tienda/cat/te-verde")).toBe("te-verde");
  });

  it("sin ruta o inválido → null", () => {
    expect(permalinkSlug("https://wp.example/")).toBeNull();
    expect(permalinkSlug("no es una url")).toBeNull();
    expect(permalinkSlug("")).toBeNull();
    expect(permalinkSlug("https://wp.example/product/%E0%A4%A/")).toBeNull();
    expect(permalinkSlug("https://wp.example/?product=te-verde")).toBe("te-verde");
  });
});
