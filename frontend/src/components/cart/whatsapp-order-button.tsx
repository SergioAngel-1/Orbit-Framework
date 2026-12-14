"use client";
import { useLocale, useTranslations } from "next-intl";
import { getPathname } from "@/i18n/navigation";
import { productHref } from "@/lib/catalog/product-href";
import { buildWhatsAppOrder, permalinkSlug } from "@/lib/checkout/whatsapp-order";
import { cn } from "@/lib/utils";
import type { StoreCart, StoreCartItem } from "@/types/woocommerce";

// ============================================================================
//  «Enviar pedido por WhatsApp»: el botón del carrito en «Únicamente pagos por
//  WhatsApp» (`isWhatsAppOnly`), en lugar de ir al checkout. Abre el chat de la
//  tienda con el carrito escrito (`lib/checkout/whatsapp-order.ts`); no se crea
//  pedido. Sin número de WhatsApp el modo no es operativo y se avisa.
//
//  Vista del starter (instancia): los textos salen de `cart.whatsappOrder` y la
//  ficha de cada línea es la ruta del starter (`productHref`) en el host actual.
// ============================================================================

/** Lo que la página lee de la config (servidor) para el botón. */
export interface WhatsAppOrderSettings {
  /** `social.whatsapp`. */
  whatsapp: string;
  /** `payments.whatsapp_only_greeting`; vacío = el saludo de los mensajes. */
  greeting: string;
}

interface Props {
  cart: StoreCart;
  settings: WhatsAppOrderSettings;
  /** Tras abrir el chat (p. ej. cerrar el cajón). */
  onSent?: () => void;
  className?: string;
}

export function WhatsAppOrderButton({ cart, settings, onSent, className }: Props) {
  const t = useTranslations("cart.whatsappOrder");
  const locale = useLocale();

  // El carrito se pinta en cliente (se pide a la API tras hidratar): aquí ya hay `window`.
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const productUrl = (item: StoreCartItem) => {
    const slug = item.couponRef?.slug || permalinkSlug(item.permalink);
    return slug && origin
      ? `${origin}${getPathname({ href: productHref({ slug }), locale })}`
      : null;
  };

  const order = buildWhatsAppOrder({
    cart,
    config: {
      social: { whatsapp: settings.whatsapp },
      payments: { whatsapp_only_greeting: settings.greeting },
    },
    texts: { greeting: t("greeting"), total: t("total"), closing: t("closing") },
    locale,
    productUrl,
  });

  if (!order) {
    return (
      <p
        role="status"
        className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
      >
        {t("unavailable")}
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <a
        href={order.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onSent}
        className={cn(
          "flex w-full items-center justify-center rounded-lg bg-brand py-3 font-semibold text-white transition-colors hover:bg-brand-dark dark:bg-accent dark:text-gray-950 dark:hover:bg-accent/85",
          className,
        )}
      >
        {t("cta")}
        <span className="sr-only"> {t("newTab")}</span>
      </a>
      <p className="text-center text-xs text-gray-500 dark:text-gray-400">
        {t("hint")}
      </p>
    </div>
  );
}
