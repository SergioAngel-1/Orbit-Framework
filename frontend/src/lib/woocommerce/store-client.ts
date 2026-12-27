import "server-only";
import { scopeHeaders } from "@/lib/hosts/scope-context";
import { CART_EVENT_HEADER, cartSignalHeaders, type CartEvent } from "./cart-signals";
import { WooCommerceError } from "./client";
import { currentRequestId } from "@/lib/observability/request-context";
import { signInternalRequest } from "@/lib/security/internal-secret";

// ============================================================================
//  Cliente de la WooCommerce Store API (wc/store/v1) — SOLO servidor.
//
//  La Store API gestiona el CARRITO y el CHECKOUT. No usa ck/cs: la sesión del
//  carrito se identifica con un `Cart-Token` (un JWT que emite WooCommerce).
//  El BFF persiste ese token en una cookie httpOnly (lo gestiona el Route
//  Handler) y lo reenvía en cada petición.
// ============================================================================

const STORE_API_URL =
  process.env.WC_STORE_API_URL ?? "http://wordpress:80/wp-json/wc/store/v1";

export interface StoreApiResult<T> {
  data: T;
  /** Token de carrito devuelto por WooCommerce (para persistir en cookie). */
  cartToken: string | null;
}

export interface StoreRequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  /** Token de carrito existente (de la cookie). */
  cartToken?: string | null;
  /**
   * JWT de acceso del usuario autenticado (WPGraphQL JWT Auth). Si se envía,
   * WooCommerce asocia las operaciones (incluido el pedido del checkout) al
   * `customer_id` real en vez de tratarlas como invitado. Es opcional: el
   * checkout de invitado sigue funcionando sin él.
   */
  authToken?: string | null;
  timeoutMs?: number;
  /**
   * Evento que se anota en el registro de carritos (módulo `abandoned-carts`), en un `GET /cart`
   * hecho a propósito. Quien lo pide comprueba antes que el módulo está encendido.
   */
  cartEvent?: CartEvent;
}

/**
 * Ejecuta una petición contra la Store API y devuelve los datos junto al
 * `Cart-Token` (nuevo o reutilizado) para que el handler lo persista.
 *
 * @throws WooCommerceError
 */
export async function storeFetch<T>(
  path: string,
  options: StoreRequestOptions = {},
): Promise<StoreApiResult<T>> {
  const {
    method = "GET",
    body,
    cartToken,
    authToken,
    timeoutMs = 10_000,
    cartEvent,
  } = options;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    // Ámbito de la tienda (tiendas por host); vacío en el principal.
    ...scopeHeaders(),
  };
  if (cartToken) {
    headers["Cart-Token"] = cartToken;
  }
  if (authToken) {
    // Autentica la operación como el usuario → Woo liga el pedido a su cuenta.
    headers["Authorization"] = `Bearer ${authToken}`;
  }
  // Lo que WordPress no ve de quien compra; una lectura normal no lleva nada.
  if (method !== "GET" || cartEvent) {
    Object.assign(headers, await cartSignalHeaders());
  }
  if (cartEvent) headers[CART_EVENT_HEADER] = cartEvent;
  const rid = currentRequestId();
  if (rid) headers["X-Request-Id"] = rid;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `${STORE_API_URL}${path}`;
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const response = await fetch(url, {
      method,
      // `hwe-bff-only` solo deja pasar a la Store API a quien llegue firmado por el BFF.
      headers: {
        ...headers,
        ...signInternalRequest({ method, url, body: payload, headers }),
      },
      body: payload,
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);

    const text = await response.text();
    const data = text ? JSON.parse(text) : null;

    if (!response.ok) {
      const storeError = data as {
        message?: string;
        code?: string;
        data?: unknown;
      } | null;
      throw new WooCommerceError(
        storeError?.message ?? `Error de la Store API (${response.status}).`,
        response.status,
        storeError?.code,
        storeError?.data,
      );
    }

    // WooCommerce devuelve el token actualizado en la cabecera Cart-Token.
    const newToken = response.headers.get("Cart-Token") ?? cartToken ?? null;

    return { data: data as T, cartToken: newToken };
  } catch (error) {
    clearTimeout(timer);
    if (error instanceof WooCommerceError) {
      throw error;
    }
    throw new WooCommerceError(
      "No se pudo contactar con la Store API de WooCommerce.",
      502,
      "wc_store_network",
    );
  }
}
