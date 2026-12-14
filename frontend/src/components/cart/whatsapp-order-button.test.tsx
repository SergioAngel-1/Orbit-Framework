// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import es from "@/i18n/messages/es.json";
import type { StoreCart } from "@/types/woocommerce";
import { WhatsAppOrderButton } from "./whatsapp-order-button";

vi.mock("@/i18n/navigation", () => ({
  getPathname: ({ href, locale }: { href: string; locale: string }) =>
    locale === "es" ? href : `/${locale}${href}`,
}));

afterEach(cleanup);

const CART = {
  items: [
    {
      key: "a",
      id: 1,
      quantity: 2,
      name: "Té verde",
      permalink: "https://wp.example/product/te-verde/",
      prices: { currency_code: "EUR", currency_minor_unit: 2 },
      totals: { line_subtotal: "1000", line_total: "1000" },
    },
  ],
  totals: { total_price: "1000", currency_code: "EUR", currency_minor_unit: 2 },
} as unknown as StoreCart;

function view(whatsapp: string, greeting = "") {
  return render(
    <NextIntlClientProvider locale="es" messages={es}>
      <WhatsAppOrderButton cart={CART} settings={{ whatsapp, greeting }} />
    </NextIntlClientProvider>,
  );
}

describe("WhatsAppOrderButton", () => {
  it("abre wa.me en pestaña nueva con el pedido y el enlace absoluto a la ficha", () => {
    view("+34 600 000 000");

    const link = screen.getByRole("link", { name: /Enviar pedido por WhatsApp/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    const url = new URL(link.getAttribute("href")!);
    expect(url.host).toBe("wa.me");
    expect(url.pathname).toBe("/34600000000");
    const text = url.searchParams.get("text")!;
    expect(text.startsWith(es.cart.whatsappOrder.greeting)).toBe(true);
    expect(text).toContain("• 2 × Té verde");
    expect(text).toContain(`${window.location.origin}/products/te-verde`);
  });

  it("sin número no ofrece el envío: avisa de que no está disponible", () => {
    view("");

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(es.cart.whatsappOrder.unavailable)).toBeTruthy();
  });
});
