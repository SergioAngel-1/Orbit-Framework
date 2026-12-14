import "server-only";
import { NextResponse } from "next/server";
import { logger } from "@/lib/observability/logger";
import { isWhatsAppOnly } from "@/lib/payments/checkout-options";
import type { SiteConfig } from "@/lib/config/types";

/** `reason` de la respuesta: el frontend la usa para volver al carrito. */
export const WHATSAPP_ONLY_REASON = "whatsapp_only";

/**
 * «Únicamente pagos por WhatsApp» cierra el checkout y el cobro (falla cerrado):
 * con el modo encendido, `POST /api/store/checkout` y `POST /api/payments/create`
 * responden **409** `{ error, reason: "whatsapp_only" }` sin crear ni cobrar nada.
 *
 * 409 y no 404: la ruta existe y vuelve a valer con solo apagar el modo; es el
 * estado de la tienda el que no admite la operación, y el `reason` le dice al
 * frontend qué hacer (llevar al carrito, donde se envía el pedido por WhatsApp).
 * El carrito (`/api/store/cart*`) no pasa por aquí: funciona igual que siempre.
 *
 * Devuelve `null` si la operación puede seguir.
 */
export function whatsAppOnlyBlock(
  config: Pick<SiteConfig, "payments">,
  route: "checkout" | "payments.create",
): NextResponse | null {
  if (!isWhatsAppOnly(config)) return null;
  logger.info(
    { event: "payments.whatsapp_only_blocked", route },
    "Checkout cerrado: la tienda recibe los pedidos por WhatsApp",
  );
  return NextResponse.json(
    {
      error: "Esta tienda recibe los pedidos por WhatsApp: no hay checkout.",
      reason: WHATSAPP_ONLY_REASON,
    },
    { status: 409 },
  );
}
