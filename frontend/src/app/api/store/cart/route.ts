import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { storeFetch } from "@/lib/woocommerce/store-client";
import { readCartToken, writeCartToken } from "@/lib/woocommerce/cart-cookie";
import {
  getCartRequestAuth,
  applyCartStockAdjustments,
} from "@/lib/woocommerce/cart-session";
import { ensureCartDestination } from "@/lib/woocommerce/cart-destination";
import { getAnonymousEmptyCart } from "@/lib/woocommerce/anonymous-cart";
import { completeStoreCart } from "@/lib/woocommerce/complete-cart";
import { requestLocale } from "@/lib/i18n/request-locale";
import { guardMutation } from "@/lib/api/guard";
import { handleApiError } from "@/lib/api/errors";
import { WooCommerceError } from "@/lib/woocommerce/client";
import { rateLimit } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/http/request-ip";
import { logger } from "@/lib/observability/logger";
import type { StoreCart } from "@/types/woocommerce";
import { withHostScope } from "@/lib/hosts/route";
import { currentScope } from "@/lib/hosts/scope-context";

export const dynamic = "force-dynamic";

/**
 * El carrito es de una sola persona (viaja con su cookie `hwe_cart`) y la respuesta
 * lleva `Set-Cookie`: ninguna caché, compartida o del navegador, debe guardarla.
 * Next no pone `Cache-Control` a un Route Handler dinámico.
 */
const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * Lecturas del carrito por ventana, por IP y carrito. Una persona lo pide una vez
 * por carga de página (el `CartProvider` vive en el layout y no se remonta al
 * navegar), así que 30 por minuto solo lo alcanza un cliente en bucle.
 */
const CART_READ_LIMIT = 30;
const CART_READ_WINDOW_SECONDS = 60;

/**
 * Clave del rate-limit de lectura. Lleva el carrito además de la IP para no
 * castigar a compradores tras CGNAT; el token va hasheado porque es la credencial
 * del carrito y no debe acabar en claro en una clave de Redis.
 */
async function cartReadLimitKey(request: Request): Promise<string> {
  const token = await readCartToken();
  const cart = token
    ? crypto.createHash("sha256").update(token).digest("hex").slice(0, 16)
    : "anon";
  return `cart_read:${getClientIp(request)}:${cart}`;
}

/** GET /api/store/cart — devuelve el carrito actual. */
export const GET = withHostScope(handleGet);

async function handleGet(request: Request) {
  // Esta lectura NO pasa por `guardMutation` (no es una escritura) y cada una acaba
  // en la Store API de WordPress, sin caché: PHP pesado que ocupa uno de los pocos
  // workers de Apache. Un solo navegador en bucle (~70 lecturas por minuto) bastó
  // para dejar a WordPress sin workers para el resto del sitio. El 429 sale ANTES de
  // tocar WordPress; fail-open si Redis no responde, como todo rate-limit no estricto.
  const rl = await rateLimit(
    await cartReadLimitKey(request),
    CART_READ_LIMIT,
    CART_READ_WINDOW_SECONDS,
  );
  if (!rl.success) {
    logger.warn(
      { event: "cart.get.rate_limited" },
      "Rate-limit en la lectura del carrito",
    );
    return NextResponse.json(
      { error: "Demasiadas peticiones. Inténtalo más tarde." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  try {
    const {
      cartToken: token,
      authToken,
      userId,
    } = await getCartRequestAuth({
      createScopedToken: false,
    });
    // Visitante sin carrito y sin sesión: no hay nada que WooCommerce tenga que
    // decir. Se responde con la forma canónica del carrito vacío (una sola lectura
    // sin token, cacheada en memoria) y SIN `Set-Cookie`: abrir una sesión de Woo
    // por visitante era lo que dejaba a WordPress sin workers. La primera alta
    // (`POST /cart/items`) sigue creando el token como siempre.
    // En una tienda (tiendas por host), sin token de este host tampoco hay carrito, aunque
    // haya sesión: el de la cuenta es el del sitio principal.
    if (!token && (!authToken || currentScope() !== null)) {
      logger.debug(
        { event: "cart.get.empty", authenticated: false },
        "Carrito vacío de visitante servido sin abrir sesión en WooCommerce",
      );
      return NextResponse.json(
        await completeStoreCart(
          await getAnonymousEmptyCart(),
          requestLocale(request.headers),
        ),
        { headers: PRIVATE_NO_STORE },
      );
    }
    const { data, cartToken } = await storeFetch<StoreCart>("/cart", {
      cartToken: token,
      authToken,
    });
    // Líneas sin existencias o por encima del máximo disponible: se quitan o
    // se reducen aquí, antes de que el cliente intente pagarlas.
    const reconciled = await applyCartStockAdjustments(data, { cartToken, authToken });
    // Un carrito con sesión que llega sin ciudad (sesión de Woo caducada o descartada)
    // la recupera de la libreta: tarifa y envío gratis dependen de ella (módulo
    // `shipping`). No hace nada si ya la tiene, si es de un invitado o sin el módulo.
    const destination = await ensureCartDestination(reconciled.cart, userId, {
      cartToken: reconciled.cartToken,
      authToken,
    });
    if (destination) {
      reconciled.cart = destination.data;
      reconciled.cartToken = destination.cartToken;
    }
    await writeCartToken(reconciled.cartToken);
    logger.info(
      {
        event: "cart.get",
        authenticated: Boolean(authToken),
        stockAdjusted: reconciled.adjusted,
        destinationSet: destination !== null,
      },
      "Carrito consultado",
    );
    return NextResponse.json(
      await completeStoreCart(reconciled.cart, requestLocale(request.headers)),
      { headers: PRIVATE_NO_STORE },
    );
  } catch (error) {
    logger.error(
      { event: "cart.get.error", err: error instanceof Error ? error.message : error },
      "Error al obtener el carrito",
    );
    return handleApiError(error);
  }
}

/**
 * ¿La respuesta tiene forma de carrito? La Store API de WooCommerce contesta al
 * vaciado con una LISTA vacía (`[]`), no con el carrito: tratarla como carrito
 * hacía reventar `completeStoreCart` (500) y el navegador se quedaba con las
 * líneas viejas hasta recargar.
 */
function isStoreCart(data: unknown): data is StoreCart {
  return (
    typeof data === "object" &&
    data !== null &&
    !Array.isArray(data) &&
    Array.isArray((data as StoreCart).items)
  );
}

/** DELETE /api/store/cart — vacía el carrito por completo. */
export const DELETE = withHostScope(handleDelete);

async function handleDelete(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "cart", limit: 30, windowSeconds: 60 },
  });
  if (blocked) return blocked;
  try {
    const { cartToken: token, authToken } = await getCartRequestAuth();
    const cleared = await storeFetch<StoreCart | unknown>("/cart/items", {
      method: "DELETE",
      cartToken: token,
      authToken,
    });
    let cart: StoreCart;
    let cartToken = cleared.cartToken ?? token;
    if (isStoreCart(cleared.data)) {
      // Alguna versión de la Store API ya devuelve el carrito vaciado.
      cart = cleared.data;
    } else {
      // Relectura con la misma sesión y el token que haya dejado el vaciado.
      const reread = await storeFetch<StoreCart>("/cart", { cartToken, authToken });
      if (!isStoreCart(reread.data)) {
        throw new WooCommerceError(
          "La Store API no devolvió un carrito tras vaciarlo.",
          502,
          "wc_store_invalid_cart",
        );
      }
      cart = reread.data;
      cartToken = reread.cartToken ?? cartToken;
    }
    await writeCartToken(cartToken);
    logger.info({ event: "cart.clear" }, "Carrito vaciado");
    return NextResponse.json(
      await completeStoreCart(cart, requestLocale(request.headers)),
      { headers: PRIVATE_NO_STORE },
    );
  } catch (error) {
    logger.error(
      {
        event: "cart.clear.error",
        err: error instanceof Error ? error.message : error,
      },
      "Error al vaciar el carrito",
    );
    return handleApiError(error);
  }
}
