import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api/guard";
import { requireModule } from "@/lib/api/modules";
import { getSession } from "@/lib/auth/session";
import { getSiteConfig } from "@/lib/config";
import { measurementAllowed } from "@/lib/hosts/measurement";
import { withHostScope } from "@/lib/hosts/route";
import { currentScope } from "@/lib/hosts/scope-context";
import { logger } from "@/lib/observability/logger";
import { readCartToken } from "@/lib/woocommerce/cart-cookie";
import { storeFetch } from "@/lib/woocommerce/store-client";

export const dynamic = "force-dynamic";

/**
 * POST /api/store/checkout/started — anota que se abrió el checkout (módulo
 * `abandoned-carts`: con el módulo apagado, 404).
 *
 * WordPress no lo ve: abrir el formulario no cambia el carrito. Es una medición propia, sin
 * datos personales, así que no depende del consentimiento de cookies. Responde 204 siempre que
 * la petición sea válida: sin carrito no hay nada que anotar, y un fallo de WordPress se queda en
 * el log porque quien compra no debe notarlo. En una tienda por host sin medición no se anota. No toca la cookie del carrito.
 */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "checkout-started", limit: 20, windowSeconds: 60 },
  });
  if (blocked) return blocked;

  const off = requireModule(await getSiteConfig(), "abandoned-carts");
  if (off) return off;
  if (!measurementAllowed(currentScope()))
    return new NextResponse(null, { status: 204 });

  try {
    const cartToken = await readCartToken();
    if (cartToken) {
      const session = await getSession();
      await storeFetch("/cart", {
        cartToken,
        authToken: session?.token,
        cartEvent: "checkout",
      });
    }
  } catch (error) {
    logger.warn(
      {
        event: "checkout.started_signal.error",
        err: error instanceof Error ? error.message : error,
      },
      "No se pudo anotar la apertura del checkout",
    );
  }
  return new NextResponse(null, { status: 204 });
}
