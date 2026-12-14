// ============================================================================
//  Pedido por WhatsApp de «Únicamente pagos por WhatsApp» (`isWhatsAppOnly`).
//
//  En ese modo la tienda no tiene checkout: el carrito de la Store API (precios
//  y existencias reales) se convierte en un mensaje al WhatsApp de la tienda
//  (`social.whatsapp`, el del botón flotante) y no se crea ningún pedido.
//
//  Módulo PURO (sin `server-only`): lo usa el carrito, que es cliente. Los
//  textos llegan como datos (`texts`, de los mensajes i18n `cart.whatsappOrder`
//  o de la instancia) y el saludo de la config (`payments.whatsapp_only_greeting`)
//  sustituye al de los textos. El enlace a cada ficha lo resuelve quien llama
//  (`productUrl`): el núcleo no impone la ruta de la ficha.
// ============================================================================

import { formatStoreAmount, stripHtml } from "@/lib/format";
import { whatsappHref } from "@/lib/config/social";
import { formatOrderItemsForMessage } from "@/lib/payments/checkout-options";
import type { SiteConfig } from "@/lib/config/types";
import type { StoreCart, StoreCartItem } from "@/types/woocommerce";

/** Textos del mensaje. La instancia los sustituye con datos (mensajes i18n). */
export interface WhatsAppOrderTexts {
  /** Primera línea, si la config no trae saludo. */
  greeting: string;
  /** Etiqueta del total («Total»). */
  total: string;
  /** Última línea; vacía = sin cierre. */
  closing: string;
}

/** Lo que el constructor lee de la config del sitio. */
export interface WhatsAppOrderConfig {
  social: Pick<SiteConfig["social"], "whatsapp">;
  payments: Partial<Pick<SiteConfig["payments"], "whatsapp_only_greeting">>;
}

export interface WhatsAppOrderInput {
  cart: Pick<StoreCart, "items" | "totals">;
  config: WhatsAppOrderConfig;
  texts: WhatsAppOrderTexts;
  /** Idioma con el que se formatean los importes. */
  locale: string;
  /** URL ABSOLUTA de la ficha de una línea; `null` o ausente = sin enlace. */
  productUrl?: (item: StoreCartItem) => string | null | undefined;
  /**
   * Formato de los importes (unidades menores, decimales de la moneda, código e idioma).
   * Ausente = `formatStoreAmount` («63.000 COP»); una instancia que prefiera otro
   * formato («$ 63.000») pasa el suyo.
   */
  formatAmount?: (
    amount: string,
    minorUnit: number,
    currencyCode: string,
    locale: string,
  ) => string;
}

export interface WhatsAppOrder {
  message: string;
  /** `https://wa.me/<dígitos>?text=…` */
  url: string;
}

/** Detalles visibles de una línea («Talla: M»); los ocultos son datos de máquina. */
function itemDetails(item: StoreCartItem): string[] {
  return (item.item_data ?? [])
    .filter((entry) => !entry.hidden && !entry.name.startsWith("hwe_item_"))
    .map((entry) => {
      const name = stripHtml(entry.name).trim();
      const value = stripHtml(entry.display || entry.value).trim();
      return name && value ? `${name}: ${value}` : name || value;
    })
    .filter((detail) => detail !== "");
}

/**
 * El texto del pedido: saludo, una viñeta por línea («• 2 × Producto (detalles):
 * importe», con el enlace a la ficha debajo), el total del carrito y el cierre.
 * Importes en unidades menores con la moneda del carrito (`formatStoreAmount`, o el
 * `formatAmount` que pase la instancia).
 * Carrito vacío → `null`.
 */
export function buildWhatsAppOrderMessage(input: WhatsAppOrderInput): string | null {
  const { cart, config, texts, locale, productUrl } = input;
  const { currency_code, currency_minor_unit } = cart.totals;
  const format = input.formatAmount ?? formatStoreAmount;
  const money = (amount: string) =>
    format(amount, currency_minor_unit, currency_code, locale);

  const lines = formatOrderItemsForMessage(
    cart.items.map((item) => ({
      name: stripHtml(item.name),
      quantity: item.quantity,
      details: itemDetails(item),
      amount: money(item.totals.line_total),
      url: productUrl?.(item) ?? null,
    })),
  );
  if (!lines) return null;

  const greeting =
    config.payments.whatsapp_only_greeting?.trim() || texts.greeting.trim();
  const total = `${texts.total.trim()}: ${money(cart.totals.total_price)}`;
  return [greeting, lines, total, texts.closing.trim()]
    .filter((block) => block !== "")
    .join("\n\n");
}

/**
 * Mensaje y URL `wa.me` del pedido. `null` si el carrito está vacío o la tienda
 * no tiene número de WhatsApp (el modo no es operativo: la vista no ofrece el
 * envío). El número acepta `+`, espacios y varios valores con « | » (usa el primero).
 */
export function buildWhatsAppOrder(input: WhatsAppOrderInput): WhatsAppOrder | null {
  const message = buildWhatsAppOrderMessage(input);
  if (!message) return null;
  const url = whatsappHref(input.config.social.whatsapp, message);
  return url ? { message, url } : null;
}

/**
 * Slug del producto a partir del `permalink` de la Store API (la URL de
 * WordPress, que en headless no es la del sitio): el último segmento de la ruta,
 * o `?product=` con enlaces permanentes simples. Sirve para armar la URL de la
 * ficha del frontend; la ficha redirige (308) al slug del idioma.
 */
export function permalinkSlug(permalink: string): string | null {
  let url: URL;
  try {
    url = new URL(permalink);
  } catch {
    return null;
  }
  const segment = url.pathname.split("/").filter(Boolean).at(-1);
  if (!segment) return url.searchParams.get("product")?.trim() || null;
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return null; // Un `%` mal formado: mejor sin enlace que uno roto.
  }
}
