import { NextResponse } from "next/server";
import { BodyTooLarge, bodyTooLarge, readJsonBody } from "@/lib/api/body";
import { storeFetch } from "@/lib/woocommerce/store-client";
import { writeCartToken } from "@/lib/woocommerce/cart-cookie";
import { getCartRequestAuth } from "@/lib/woocommerce/cart-session";
import { completeStoreCart } from "@/lib/woocommerce/complete-cart";
import { requestLocale } from "@/lib/i18n/request-locale";
import { guardMutation } from "@/lib/api/guard";
import { handleApiError } from "@/lib/api/errors";
import {
  addItemSchema,
  updateItemSchema,
  removeItemSchema,
} from "@/lib/validation/store";
import { logger } from "@/lib/observability/logger";
import type { StoreCart } from "@/types/woocommerce";
import { withHostScope } from "@/lib/hosts/route";

export const dynamic = "force-dynamic";

/**
 * Lee el JSON del carrito. Un JSON inválido sigue devolviendo `null` (422 como
 * hasta ahora); un cuerpo por encima del tope propaga `BodyTooLarge` para que el
 * handler responda 413.
 */
async function readBody(request: Request): Promise<unknown> {
  try {
    return await readJsonBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) throw error;
    return null;
  }
}

/** POST /api/store/cart/items — añade un producto al carrito. */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "cart", limit: 60, windowSeconds: 60 },
  });
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await readBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    throw error;
  }

  const parsed = addItemSchema.safeParse(body);
  if (!parsed.success) {
    logger.warn(
      { event: "cart.add_item.validation" },
      "Datos inválidos al añadir producto al carrito",
    );
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
      { status: 422 },
    );
  }
  try {
    const { cartToken: token, authToken } = await getCartRequestAuth();
    const { data, cartToken } = await storeFetch<StoreCart>("/cart/add-item", {
      method: "POST",
      body: parsed.data,
      cartToken: token,
      authToken,
    });
    await writeCartToken(cartToken);
    logger.info(
      { event: "cart.add_item.success", productId: parsed.data.id },
      "Producto añadido al carrito",
    );
    return NextResponse.json(
      await completeStoreCart(data, requestLocale(request.headers)),
    );
  } catch (error) {
    logger.error(
      {
        event: "cart.add_item.error",
        err: error instanceof Error ? error.message : error,
      },
      "Error al añadir producto al carrito",
    );
    return handleApiError(error);
  }
}

/** PATCH /api/store/cart/items — actualiza la cantidad de una línea. */
export const PATCH = withHostScope(handlePatch);

async function handlePatch(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "cart", limit: 60, windowSeconds: 60 },
  });
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await readBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    throw error;
  }

  const parsed = updateItemSchema.safeParse(body);
  if (!parsed.success) {
    logger.warn(
      { event: "cart.update_item.validation" },
      "Datos inválidos al actualizar ítem del carrito",
    );
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
      { status: 422 },
    );
  }
  try {
    const { cartToken: token, authToken } = await getCartRequestAuth();
    const { data, cartToken } = await storeFetch<StoreCart>("/cart/update-item", {
      method: "POST",
      body: parsed.data,
      cartToken: token,
      authToken,
    });
    await writeCartToken(cartToken);
    logger.info(
      { event: "cart.update_item.success", key: parsed.data.key },
      "Ítem del carrito actualizado",
    );
    return NextResponse.json(
      await completeStoreCart(data, requestLocale(request.headers)),
    );
  } catch (error) {
    logger.error(
      {
        event: "cart.update_item.error",
        err: error instanceof Error ? error.message : error,
      },
      "Error al actualizar ítem del carrito",
    );
    return handleApiError(error);
  }
}

/** DELETE /api/store/cart/items — quita una línea del carrito (por `key`). */
export const DELETE = withHostScope(handleDelete);

async function handleDelete(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "cart", limit: 60, windowSeconds: 60 },
  });
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await readBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    throw error;
  }

  const parsed = removeItemSchema.safeParse(body);
  if (!parsed.success) {
    logger.warn(
      { event: "cart.remove_item.validation" },
      "Datos inválidos al eliminar ítem del carrito",
    );
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
      { status: 422 },
    );
  }
  try {
    const { cartToken: token, authToken } = await getCartRequestAuth();
    const { data, cartToken } = await storeFetch<StoreCart>("/cart/remove-item", {
      method: "POST",
      body: parsed.data,
      cartToken: token,
      authToken,
    });
    await writeCartToken(cartToken);
    logger.info(
      { event: "cart.remove_item.success", key: parsed.data.key },
      "Ítem eliminado del carrito",
    );
    return NextResponse.json(
      await completeStoreCart(data, requestLocale(request.headers)),
    );
  } catch (error) {
    logger.error(
      {
        event: "cart.remove_item.error",
        err: error instanceof Error ? error.message : error,
      },
      "Error al eliminar ítem del carrito",
    );
    return handleApiError(error);
  }
}
