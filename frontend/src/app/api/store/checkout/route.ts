import { NextResponse } from "next/server";
import { BodyTooLarge, bodyTooLarge, readJsonBody } from "@/lib/api/body";
import { cookies } from "next/headers";
import { storeFetch } from "@/lib/woocommerce/store-client";
import { WooCommerceError, wcFetch } from "@/lib/woocommerce/client";
import { getSession } from "@/lib/auth/session";
import { rememberGuestOrder } from "@/lib/checkout/guest-order-cookie";
import {
  readCartToken,
  writeCartToken,
  clearCartToken,
} from "@/lib/woocommerce/cart-cookie";
import { guardMutation } from "@/lib/api/guard";
import { handleApiError } from "@/lib/api/errors";
import { checkoutSchema } from "@/lib/validation/store";
import { logger } from "@/lib/observability/logger";
import { getSiteConfig } from "@/lib/config";
import { getGeoPack } from "@/lib/geo";
import { applyGeoPack } from "@/lib/geo/address";
import { canSubmitCheckout } from "@/lib/validation/checkout-guard";
import {
  ONLINE_PAYMENT_METHOD,
  WHATSAPP_PAYMENT_METHOD,
  enabledPaymentChoices,
  paymentChoiceFor,
} from "@/lib/payments/checkout-options";
import { markOrderAwaitingPaymentLink } from "@/lib/payments/orders";
import { whatsAppOnlyBlock } from "@/lib/payments/whatsapp-only-guard";
import { getClientIp } from "@/lib/http/request-ip";
import { routing } from "@/i18n/routing";
import { checkoutReturnUrl } from "@/lib/checkout/return-url";
import { CONSENT_RECEIPT_COOKIE } from "@/lib/analytics/consent-record";
import {
  effectiveTrackingPermissions,
  optOutDefaultEnabled,
  orderTrackingMetaData,
  type OrderTrackingContext,
  type TrackingPermissions,
} from "@/lib/analytics/order-tracking";
import {
  isValidIdempotencyKey,
  reserveIdempotencyKey,
  storeIdempotentResult,
  releaseIdempotencyKey,
} from "@/lib/security/idempotency";
import {
  STORE_API_IDENTITY_NAMESPACE,
  identityFromMeta,
  orderIdentityMetaData,
  storeApiIdentityExtension,
  type CustomerIdentity,
} from "@/lib/customer/identity";
import { attachIdentity } from "@/lib/customer/identity-api";
import { getShippingMethods } from "@/lib/shipping";
import { readShippingStatus } from "@/lib/shipping/status";
import { shippingErrorText, type ShippingErrorKey } from "@/lib/shipping/errors";
import { requestLocale } from "@/lib/i18n/request-locale";
import { isModuleEnabled } from "@/lib/config/modules";
import { parseLoyaltyCartExtension } from "@/lib/loyalty/cart";
import {
  loyaltyCheckoutErrorReason,
  orderPaidWithPoints,
  type LoyaltyCheckoutErrorReason,
} from "@/lib/loyalty/checkout";
import {
  membershipCheckoutError,
  membershipCheckoutMessage,
} from "@/lib/memberships/checkout";
import { identityPolicy } from "@/lib/customer/policy";
import { resolveCheckoutIdentity } from "@/lib/checkout/identity";
import type {
  StoreCart,
  StoreCheckoutResponse,
  WooCustomer,
  WooMetaData,
} from "@/types/woocommerce";
import { withHostScope } from "@/lib/hosts/route";
import { requestDeviceCookieName } from "@/lib/hosts/cookie-host";
import { currentScope } from "@/lib/hosts/scope-context";
import { measurementAllowed } from "@/lib/hosts/measurement";
import { configForScope } from "@/lib/hosts/base-url";

export const dynamic = "force-dynamic";

/**
 * Mensajes de los fallos del canje al crear el pedido. El `reason` es lo que
 * interpreta el frontend; el texto es solo para mostrar. Ninguno escribe el
 * nombre de la unidad de fidelización: es configurable por instancia.
 */
const LOYALTY_REDEEM_MESSAGE: Record<LoyaltyCheckoutErrorReason, string> = {
  loyalty_insufficient_points:
    "El saldo de fidelización cambió y el canje ya no se puede aplicar. Revisa el carrito e inténtalo de nuevo.",
  loyalty_redeem_failed:
    "No se pudo confirmar el canje de fidelización. Revisa el carrito e inténtalo de nuevo.",
};

/** Texto del 409 según el estado del envío; sin estado (módulo apagado) vale «sin tarifas». */
const NO_RATE_MESSAGE: Partial<Record<string, ShippingErrorKey>> = {
  needs_address: "needsAddress",
  needs_location: "needsLocation",
  out_of_coverage: "outOfCoverage",
};

/** Respuesta del checkout: la de la Store API y la marca de pago con puntos. */
type CheckoutResponse = StoreCheckoutResponse & { paid_with_points: true };

/**
 * POST /api/store/checkout
 * Crea el pedido a partir del carrito actual (Store API).
 *
 * Idempotencia: si el cliente envía la cabecera `Idempotency-Key`, reintentos
 * con la misma clave no crean pedidos duplicados (replay de la respuesta).
 *
 * El cobro real se confirma vía webhook de la pasarela; aquí solo se crea el
 * pedido.
 *
 * Con «Únicamente pagos por WhatsApp» encendido responde 409
 * `{ error, reason: "whatsapp_only" }` sin crear nada (`whatsAppOnlyBlock`).
 *
 * Sesión: obligatoria salvo que `ecommerce.checkout_login_required` esté
 * apagado en el Control Center (compra de invitado).
 *
 * Con sesión, vinculación de propietario por DOS vías complementarias (defensa
 * en profundidad):
 *   1. Se reenvía el JWT a la Store API (Woo liga el `customer_id` de forma
 *      nativa cuando la petición está autenticada), y
 *   2. tras crear el pedido se confirma/fija el `customer_id` vía wc/v3: la
 *      respuesta de la Store API ya trae el `customer_id` del pedido; si no es el
 *      de la sesión, se fija en la misma escritura que las metas del pedido.
 *
 * Tras crear el pedido, el número de vueltas a WordPress es lo que tarda la
 * compra en responder: los extras de envío se leen a la vez que se crea el
 * pedido, y propietario, documento y medición van en UNA escritura cuya
 * respuesta ya dice si el pedido quedó pagado con puntos. El paso a «En espera»
 * (el que dispara los correos) sigue siendo lo último.
 * Sin sesión, el pedido queda de invitado (`customer_id = 0`) y su `order_key`
 * se guarda en una cookie httpOnly: es la prueba de propiedad que luego autoriza
 * a pagarlo y ver su confirmación (`lib/checkout/order-access.ts`).
 */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "checkout", limit: 10, windowSeconds: 60, strict: true },
  });
  if (blocked) return blocked;

  // «Únicamente pagos por WhatsApp»: sin checkout ni pedido (409, falla cerrado).
  const closed = whatsAppOnlyBlock(await getSiteConfig(), "checkout");
  if (closed) return closed;

  // El flag se consulta solo sin sesión: con ella el checkout siempre vale. Con
  // WordPress caído `getSiteConfig` cae al valor por defecto (login obligatorio):
  // no se abre la compra de invitado sin que nadie lo haya pedido.
  const session = await getSession();
  if (!session && (await getSiteConfig()).ecommerce.checkout_login_required) {
    return handleApiError(new Error("UNAUTHENTICATED"));
  }

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    logger.warn({ event: "checkout.invalid_json" }, "JSON inválido en checkout");
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    logger.warn(
      { event: "checkout.validation_error" },
      "Validación fallida en checkout",
    );
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
      { status: 422 },
    );
  }

  // Direcciones según el paquete de país de la tienda: el estado se valida contra
  // la lista del paquete (y contra la ciudad) y sale normalizado a lo que exige
  // WooCommerce; nunca se rellena una división por defecto.
  const [geoPack, config] = await Promise.all([getGeoPack(), getSiteConfig()]);
  const geo = applyGeoPack(geoPack, {
    billing_address: parsed.data.billing_address,
    shipping_address: parsed.data.shipping_address,
  });
  if (Object.keys(geo.details).length > 0) {
    logger.warn(
      { event: "checkout.address_invalid" },
      "Dirección inválida en checkout",
    );
    return NextResponse.json(
      { error: "Datos inválidos.", details: geo.details },
      { status: 422 },
    );
  }
  const input = { ...parsed.data, ...geo.addresses };

  // Extras de envío elegidos (módulo `shipping`). Se calculan aquí —no después
  // de crear el pedido— porque un pedido que nace en total 0 (puntos, cupón del
  // 100 %, descuento de socio…) lo deja WooCommerce pagado por su camino nativo y
  // ningún cargo posterior se cobra: si se piden a la vez, el checkout responde 422.
  const methodIds = isModuleEnabled(config, "shipping")
    ? (parsed.data.shipping_method_ids ?? [])
    : [];

  // Medio de pago: solo los del checkout (pago en línea, link por WhatsApp,
  // efectivo), cada uno si está activado en el Control Center. Cualquier otro
  // gateway que WooCommerce tenga activo no se ofrece en el sitio, y se
  // rechaza ANTES de reservar la clave de idempotencia.
  const requestedMethod = parsed.data.payment_method;
  const choice = paymentChoiceFor(requestedMethod);
  if (!choice) {
    logger.warn(
      { event: "checkout.payment_method_invalid", paymentMethod: requestedMethod },
      "Medio de pago no válido en checkout",
    );
    return NextResponse.json({ error: "Medio de pago no válido." }, { status: 422 });
  }
  if (!enabledPaymentChoices(config).includes(choice)) {
    logger.warn(
      { event: "checkout.payment_method_disabled", paymentMethod: requestedMethod },
      "Medio de pago desactivado en checkout",
    );
    return NextResponse.json(
      { error: "Ese medio de pago no está disponible." },
      { status: 422 },
    );
  }

  // --- Documento + aceptación de términos (módulo `customer-identity`) ---
  // Con el módulo apagado no se pide nada. Con sesión, lo que la cuenta ya tenga
  // manda (ver `resolveCheckoutIdentity`); lo que falte sale del formulario y se
  // guarda en la cuenta ANTES de crear el pedido: un documento de otra cuenta no
  // puede acabar en una compra.
  const policy = identityPolicy(config, geoPack);
  let orderIdentity: CustomerIdentity | null = null;
  if (policy.enabled) {
    try {
      const stored = session
        ? identityFromMeta(
            (await wcFetch<WooCustomer>(`/customers/${Number(session.userId)}`))
              .meta_data,
          )
        : null;
      const resolved = resolveCheckoutIdentity(stored, parsed.data, policy);
      if (!resolved.ok) {
        return NextResponse.json(
          { error: resolved.error, details: { [resolved.field]: [resolved.error] } },
          { status: 422 },
        );
      }
      orderIdentity = resolved.identity;

      if (session && resolved.persist) {
        const saved = await attachIdentity(Number(session.userId), resolved.persist);
        if (
          !saved.ok &&
          (saved.reason === "document_taken" || saved.reason === "document_locked")
        ) {
          const message = "Este documento ya está registrado en otra cuenta.";
          return NextResponse.json(
            { error: message, details: { identity: [message] } },
            { status: 409 },
          );
        }
        if (!saved.ok) {
          // WordPress no respondió: el pedido lleva igualmente su documento y su
          // aceptación; la cuenta los volverá a pedir en la próxima compra.
          logger.error(
            {
              event: "checkout.identity_persist_failed",
              userId: session.userId,
              reason: saved.reason,
            },
            "No se pudo guardar el documento/aceptación en la cuenta",
          );
        }
      }
    } catch (error) {
      logger.error(
        {
          event: "checkout.identity_error",
          err: error instanceof Error ? error.message : error,
        },
        "No se pudo leer la identidad del cliente",
      );
      return handleApiError(error);
    }
  }

  // --- Idempotencia (opcional pero recomendada) ---
  const idemKey = request.headers.get("Idempotency-Key");
  const useIdempotency = isValidIdempotencyKey(idemKey);

  if (useIdempotency) {
    const state = await reserveIdempotencyKey(idemKey);
    if (state.status === "replay") {
      logger.info(
        { event: "checkout.idempotent_replay" },
        "Replay de checkout idempotente",
      );
      return NextResponse.json(state.body, { status: state.statusCode });
    }
    if (state.status === "conflict") {
      logger.warn(
        { event: "checkout.idempotent_conflict" },
        "Conflicto de idempotencia en checkout",
      );
      return NextResponse.json(
        { error: "Un pedido con esta clave ya se está procesando o se completó." },
        { status: 409 },
      );
    }
  }

  try {
    const token = await readCartToken();

    // Tiendas por host: sin el carrito de ESTE host no hay nada que pagar. Mandar solo el
    // JWT haría que WooCommerce abriera (y pagara) el carrito del sitio principal.
    if (currentScope() !== null && !token) {
      if (useIdempotency) await releaseIdempotencyKey(idemKey);
      return NextResponse.json({ error: "El carrito está vacío." }, { status: 400 });
    }

    // Guard de envío del servidor: si el carrito necesita envío y Woo no ofrece
    // ninguna tarifa (zona mal configurada, país no cubierto), no se crea el
    // pedido con envío 0. El cliente ya aplica la misma regla, pero una petición
    // manual podría saltársela.
    const cartCheck = await storeFetch<StoreCart>("/cart", {
      cartToken: token,
      authToken: session?.token,
    });
    if (!canSubmitCheckout(cartCheck.data)) {
      // No se creó ningún pedido: libera la reserva para que un reintento
      // legítimo no choque con un «processing» fantasma.
      if (useIdempotency) await releaseIdempotencyKey(idemKey);
      // El estado del envío (módulo `shipping`) explica por qué no hay tarifa: sin pin,
      // fuera de cobertura, sin dirección… El cliente lo muestra en vez de «sin envío».
      const shippingStatus = readShippingStatus(cartCheck.data)?.status ?? null;
      logger.warn(
        {
          event: "checkout.shipping_guard_blocked",
          userId: session?.userId ?? null,
          shippingStatus,
        },
        "Checkout bloqueado: el carrito necesita envío y no hay tarifa disponible",
      );
      return NextResponse.json(
        {
          error: shippingErrorText(
            requestLocale(request.headers),
            (shippingStatus && NO_RATE_MESSAGE[shippingStatus]) || "noRates",
          ),
          status: shippingStatus,
        },
        { status: 409 },
      );
    }

    // Canje de fidelización: un carrito en total 0 con puntos aplicados no
    // necesita pago. La prueba definitiva es la meta que escribe WordPress al
    // confirmar el cargo; aquí solo se decide cómo tratarlo.
    const loyaltyCart =
      isModuleEnabled(config, "loyalty") && config.loyalty?.points_enabled === true
        ? parseLoyaltyCartExtension(cartCheck.data)
        : null;
    // El total de la Store API viaja en unidades menores como string. Un
    // carrito sin total (respuesta incompleta) NO se da por pagado: sin una
    // prueba de que el canje lo cubre, manda el flujo normal.
    const totalRaw = cartCheck.data.totals?.total_price;
    const totalMinor =
      typeof totalRaw === "string" && totalRaw.trim() !== "" ? Number(totalRaw) : NaN;
    const totalIsZero = Number.isFinite(totalMinor) && totalMinor === 0;
    const paidWithPoints =
      totalIsZero && loyaltyCart !== null && loyaltyCart.points_applied > 0;

    // Los extras de envío se suman por wc/v3 DESPUÉS de crear el pedido. Un pedido
    // que nace en total 0 lo cobra WooCommerce por su camino nativo
    // (`process_without_payment` → `payment_complete`): nace pagado y ningún cargo
    // posterior se cobra. Da igual la causa del 0 —puntos, cupón del 100 %,
    // descuento de socio—: se rechaza antes de crear nada (y antes de leer los
    // métodos de envío). El motivo de puntos se conserva por compatibilidad.
    if (totalIsZero && methodIds.length > 0) {
      if (useIdempotency) await releaseIdempotencyKey(idemKey);
      const reason = paidWithPoints
        ? "loyalty_full_payment_with_shipping_extras"
        : "zero_total_with_shipping_extras";
      logger.warn(
        {
          event: "checkout.zero_total_extras_blocked",
          reason,
          userId: session?.userId ?? null,
          count: methodIds.length,
        },
        "Pedido en total 0 incompatible con extras de envío",
      );
      return NextResponse.json(
        {
          error: paidWithPoints
            ? "El pago completo con fidelización no admite extras de envío. Quita los extras e inténtalo de nuevo."
            : "El total de este pedido ya es 0 (cupón, descuento o puntos) y no admite extras de envío. Quita los extras e inténtalo de nuevo.",
          reason,
        },
        { status: 422 },
      );
    }

    // Medios que Woo ofrece para ESTE carrito (salen del propio carrito: el
    // `GET /checkout` no los trae y crea un pedido borrador en cada llamada).
    // Lista vacía = desconocida: decide la Store API.
    const available = cartCheck.data.payment_methods ?? [];
    let paymentMethod: string = requestedMethod;
    if (paidWithPoints) {
      // Total 0 por puntos: Woo deja el pedido pagado por su camino nativo y
      // ninguna pasarela cobra. Se CONSERVA el medio que pidió el cliente, sin
      // validarlo ni sustituirlo contra los de Woo: cambiarlo falsearía el
      // registro del pedido y no hay nada que cobrar. El BFF no crea pago.
      logger.info(
        {
          event: "checkout.loyalty_paid_with_points",
          userId: session?.userId ?? null,
          paymentMethod,
        },
        "Pedido en total 0 por fidelización: sin pago",
      );
    } else if (
      paymentMethod !== ONLINE_PAYMENT_METHOD &&
      available.length > 0 &&
      !available.includes(paymentMethod)
    ) {
      // Efectivo o WhatsApp pedido y Woo no lo ofrece (ajuste desalineado):
      // sustituirlo cambiaría el medio de pago sin que el cliente lo sepa.
      throw new PaymentMethodUnavailableError();
    } else if (available.length > 0 && !available.includes(paymentMethod)) {
      // Nunca `cod` ni WhatsApp: un pago en línea no puede acabar sin cobro.
      const preferred = [ONLINE_PAYMENT_METHOD, "bacs", "cheque"] as const;
      const charging = preferred.find((id) => available.includes(id));
      // Si Woo no ofrece ninguno, tampoco se cae a lo primero que ofrezca (`cod`,
      // WhatsApp): el pedido nacería como efectivo y «Pagar ahora» fallaría después.
      if (!charging) throw new PaymentMethodUnavailableError();
      paymentMethod = charging;
      logger.info(
        {
          event: "checkout.payment_method_fallback",
          requested: requestedMethod,
          used: paymentMethod,
          available,
        },
        "payment_method sustituido por uno disponible",
      );
    }

    // Importes vigentes de los extras de envío: se leen a la vez que se crea el
    // pedido (no dependen de él) en vez de después. `getShippingMethods` no lanza;
    // aun así la promesa se marca atendida por si el pedido falla antes de usarla.
    const methodsRead =
      methodIds.length > 0 ? getShippingMethods({ fresh: true }) : null;
    methodsRead?.catch(() => undefined);

    // Campos explícitos: `identity`, `terms_accepted` y `tracking` son del BFF y no viajan
    // a la Store API tal cual; lo que el BFF resolvió va en `extensions` para que el
    // pedido NAZCA con su documento (ver `storeApiIdentityExtension`).
    const { data, cartToken } = await storeFetch<StoreCheckoutResponse>("/checkout", {
      method: "POST",
      body: {
        billing_address: input.billing_address,
        shipping_address: input.shipping_address,
        payment_data: input.payment_data,
        customer_note: input.customer_note,
        payment_method: paymentMethod,
        ...(orderIdentity
          ? {
              extensions: {
                [STORE_API_IDENTITY_NAMESPACE]:
                  storeApiIdentityExtension(orderIdentity),
              },
            }
          : {}),
      },
      cartToken: token,
      // Vía 1: si hay sesión, autenticamos la creación del pedido como el usuario.
      authToken: session?.token,
    });

    // El carrito queda consumido: reiniciamos el token para empezar uno nuevo.
    if (cartToken) {
      await writeCartToken(cartToken);
    } else {
      await clearCartToken();
    }

    if (data.order_id && !session && data.order_key) {
      // Invitado: sin cuenta a la que ligarlo, la order_key es la prueba de
      // propiedad para pagar y ver la confirmación desde este navegador.
      await rememberGuestOrder({ orderId: data.order_id, orderKey: data.order_key });
    }

    // Extras de envío (módulo `shipping`): cargos aditivos del pedido. Van ANTES del paso a
    // «En espera», que es el que dispara los correos, y un fallo no pierde el pedido. Van
    // en su propia escritura: añadir `fee_lines` no es idempotente y no se mezcla con nada
    // que se pueda reintentar.
    if (data.order_id && methodsRead) {
      try {
        await applyShippingMethodFees(data.order_id, methodIds, methodsRead);
      } catch (feeError) {
        logger.error(
          {
            event: "checkout.shipping_fees_failed",
            order_id: data.order_id,
            err: feeError instanceof Error ? feeError.message : feeError,
          },
          "No se pudieron aplicar los extras de envío al pedido; requiere conciliación",
        );
      }
    }

    // Vía 2 (salvaguarda del propietario): la Store API devuelve el `customer_id` con el
    // que nació el pedido. Si ya es el de la sesión (vía 1), no hace falta leer el pedido
    // ni reescribirlo; si no (o la respuesta no lo trae), se fija en la escritura de abajo.
    const ownerId = session ? Number(session.userId) : null;
    const fixOwner =
      ownerId !== null &&
      Number.isInteger(ownerId) &&
      ownerId > 0 &&
      data.customer_id !== ownerId;

    // Documento y aceptación en el pedido (salvaguarda: ya llegaron en `extensions`
    // al crearlo), contexto de medición y, si hace falta, el propietario: UNA sola
    // escritura, idempotente. Lo de medición es lo que hace falta para mandar la compra
    // desde el servidor cuando la pasarela confirme (consentimiento, cookies del píxel,
    // IP y navegador del comprador). Va ANTES del paso a «En espera», que es el que
    // dispara los correos. Un fallo aquí no pierde el pedido.
    let savedOrder: { meta_data?: WooMetaData[] } | null = null;
    if (data.order_id) {
      try {
        const context = await trackingContext(
          request,
          parsed.data.tracking,
          data.order_id,
        );
        savedOrder = await wcFetch<{ meta_data?: WooMetaData[] }>(
          `/orders/${data.order_id}`,
          {
            method: "PUT",
            body: {
              ...(fixOwner ? { customer_id: ownerId } : {}),
              meta_data: [
                ...(orderIdentity ? orderIdentityMetaData(orderIdentity) : []),
                ...orderTrackingMetaData(context, optOutDefaultEnabled()),
              ],
            },
          },
        );
        if (fixOwner) {
          logger.info(
            { event: "checkout.link_owner", order_id: data.order_id, userId: ownerId },
            "Pedido ligado al cliente autenticado",
          );
        }
      } catch (trackingError) {
        logger.error(
          {
            event: "checkout.order_tracking_failed",
            order_id: data.order_id,
            err: trackingError instanceof Error ? trackingError.message : trackingError,
          },
          "No se pudo guardar el contexto de medición en el pedido",
        );
        // El propietario no se puede quedar sin fijar por un fallo de las metas: se
        // reintenta solo (lectura y, si hace falta, escritura idempotente).
        if (fixOwner) {
          try {
            await ensureOrderOwner(data.order_id, ownerId);
          } catch (linkError) {
            logger.error(
              {
                event: "checkout.link_owner_failed",
                order_id: data.order_id,
                userId: session?.userId,
                err: linkError instanceof Error ? linkError.message : linkError,
              },
              "No se pudo ligar el pedido al cliente; requiere conciliación",
            );
          }
        }
      }
    }

    // La prueba de «pagado con puntos» es la meta del pedido, no la extensión del
    // carrito ni el navegador. La trae la respuesta de la escritura de arriba; solo si
    // esa escritura falló (o no trajo metas) se lee el pedido. Si WordPress no la
    // escribió, se sigue el flujo normal (pasarela) y se registra la incoherencia.
    let paidWithPointsConfirmed = false;
    if (paidWithPoints && data.order_id) {
      const flag = Array.isArray(savedOrder?.meta_data)
        ? orderPaidWithPoints(savedOrder.meta_data)
        : await readOrderPaidWithPoints(data.order_id);
      paidWithPointsConfirmed = flag === true;
      if (flag === false) {
        logger.error(
          {
            event: "checkout.paid_with_points_missing",
            order_id: data.order_id,
            userId: session?.userId ?? null,
          },
          "El carrito venía pagado con fidelización pero el pedido no tiene la marca",
        );
      }
    }

    // Link de pago por WhatsApp: el pedido pasa a «En espera» (ver
    // `markOrderAwaitingPaymentLink`), que es lo que dispara los correos. Un
    // fallo aquí no invalida el pedido ya creado: se registra para conciliar.
    // Un pedido pagado con puntos NO pasa por aquí: no falta ningún pago.
    if (
      data.order_id &&
      paymentMethod === WHATSAPP_PAYMENT_METHOD &&
      !paidWithPointsConfirmed
    ) {
      try {
        await markOrderAwaitingPaymentLink(data.order_id);
      } catch (holdError) {
        logger.error(
          {
            event: "checkout.on_hold_failed",
            order_id: data.order_id,
            err: holdError instanceof Error ? holdError.message : holdError,
          },
          "No se pudo pasar el pedido a «En espera»; no se enviaron sus correos",
        );
      }
    }

    // El frontend usa esta marca para ir directo a la confirmación: no debe
    // llamar a `/api/payments/create` ni esperar un link de pago.
    const response: StoreCheckoutResponse | CheckoutResponse = paidWithPointsConfirmed
      ? { ...data, paid_with_points: true }
      : data;

    if (useIdempotency) {
      await storeIdempotentResult(idemKey, response, 201);
    }

    logger.info(
      {
        event: "checkout.success",
        order_id: data.order_id,
        userId: session?.userId ?? null,
        guest: !session,
        paid_with_points: paidWithPointsConfirmed,
      },
      "Pedido creado en checkout",
    );
    return NextResponse.json(response, { status: 201 });
  } catch (error) {
    // Libera la reserva para permitir un reintento legítimo.
    if (useIdempotency) {
      await releaseIdempotencyKey(idemKey);
    }
    if (error instanceof PaymentMethodUnavailableError) {
      return NextResponse.json(
        { error: "Ese medio de pago no está disponible." },
        { status: 422 },
      );
    }
    // Errores del módulo de membresías al crear el pedido: el nivel pudo
    // caducar, congelarse o retirarse con el carrito ya lleno, o la línea de
    // membresía no se puede comprar. Se devuelve un motivo estable y los datos
    // que explican el rechazo, con 409 (el carrito entra en conflicto con el
    // estado actual de la membresía).
    if (error instanceof WooCommerceError) {
      const membership = membershipCheckoutError(error.code, error.data);
      if (membership) {
        logger.error(
          {
            event: "checkout.membership_error",
            reason: membership.reason,
            code: error.code,
            userId: session?.userId ?? null,
          },
          "La membresía no permite crear el pedido",
        );
        return NextResponse.json(
          {
            error: membershipCheckoutMessage(
              membership.reason,
              requestLocale(request.headers),
            ),
            reason: membership.reason,
            ...membership.details,
          },
          { status: 409 },
        );
      }
    }
    // Errores del canje al crear el pedido: el pedido NO nace con un descuento
    // sin respaldo. Se devuelve un motivo estable para que el frontend lleve al
    // cliente al carrito, en vez de un 400 genérico de la Store API.
    if (error instanceof WooCommerceError) {
      const reason = loyaltyCheckoutErrorReason(error.code);
      if (reason) {
        logger.error(
          {
            event: "checkout.loyalty_redeem_error",
            reason,
            code: error.code,
            userId: session?.userId ?? null,
          },
          "El canje de fidelización no se pudo confirmar al crear el pedido",
        );
        return NextResponse.json(
          { error: LOYALTY_REDEEM_MESSAGE[reason], reason },
          { status: 409 },
        );
      }
    }
    logger.error(
      { event: "checkout.error", err: error instanceof Error ? error.message : error },
      "Error en checkout",
    );
    return handleApiError(error);
  }
}

/**
 * Lee la marca de pago con puntos del pedido recién creado (wc/v3).
 *
 * Devuelve `null` si no se pudo leer: el checkout sigue el flujo normal y el
 * fallo queda registrado; nunca se anuncia un pago que no está demostrado.
 */
async function readOrderPaidWithPoints(orderId: number): Promise<boolean | null> {
  try {
    const order = await wcFetch<{ meta_data?: WooMetaData[] }>(`/orders/${orderId}`);
    return orderPaidWithPoints(order.meta_data);
  } catch (error) {
    logger.error(
      {
        event: "checkout.paid_with_points_read_failed",
        order_id: orderId,
        err: error instanceof Error ? error.message : error,
      },
      "No se pudo leer la marca de pago con fidelización del pedido",
    );
    return null;
  }
}

/**
 * Garantiza que el pedido pertenezca al usuario indicado. Solo escribe si el
 * pedido sigue como invitado (`customer_id = 0`) o pertenece a otro id, de modo
 * que sea idempotente cuando la Store API ya lo asoció correctamente. Es el camino
 * de reserva: lo normal es fijarlo en la escritura de metas del checkout.
 */
async function ensureOrderOwner(orderId: number, userId: number): Promise<void> {
  if (!Number.isInteger(userId) || userId <= 0) return;

  const order = await wcFetch<{ customer_id: number }>(`/orders/${orderId}`);
  if (order.customer_id === userId) {
    return; // Ya está ligado (probablemente vía la Store API autenticada).
  }

  await wcFetch(`/orders/${orderId}`, {
    method: "PUT",
    body: { customer_id: userId },
  });
  logger.info(
    { event: "checkout.link_owner", order_id: orderId, userId },
    "Pedido ligado al cliente autenticado",
  );
}

/**
 * Suma al pedido los métodos de envío extra elegidos como líneas de cargo (`fee_lines`).
 * Los importes llegan frescos de WordPress (`fresh`, leídos mientras se creaba el pedido),
 * no de la caché ISR: lo cobrado es lo vigente, y un id que ya no existe o está inactivo
 * simplemente no cuenta.
 */
async function applyShippingMethodFees(
  orderId: number,
  methodIds: number[],
  methodsRead: Promise<Awaited<ReturnType<typeof getShippingMethods>>>,
): Promise<void> {
  const methods = await methodsRead;
  const selected = new Set(methodIds);
  const feeLines = methods
    .filter((m) => selected.has(m.id))
    .map((m) => ({ name: m.name, total: String(m.addedValue), tax_status: "none" }));

  if (feeLines.length === 0) {
    if (methods.length === 0) {
      logger.warn(
        {
          event: "checkout.shipping_fees_empty_fetch",
          order_id: orderId,
          method_ids: methodIds,
        },
        "No se leyó ningún método de envío al aplicar los extras: posible fallo de WordPress",
      );
    }
    return;
  }

  await wcFetch(`/orders/${orderId}`, { method: "PUT", body: { fee_lines: feeLines } });
  logger.info(
    {
      event: "checkout.shipping_fees_applied",
      order_id: orderId,
      count: feeLines.length,
    },
    "Extras de envío aplicados al pedido",
  );
}

/** Medio activado en el panel pero no ofrecido por WooCommerce para este carrito. */
class PaymentMethodUnavailableError extends Error {
  constructor() {
    super("payment_method_unavailable");
  }
}

/**
 * Lo que necesita la Conversions API para mandar la compra cuando la pasarela
 * la confirme: el permiso de medición que declara el navegador y, solo si algún
 * servicio de servidor lo tiene, las cookies del píxel, la IP y el navegador del
 * comprador (el pedido lo crea el BFF, así que WooCommerce guarda la IP del
 * servidor, no la suya), la URL de «gracias» en su idioma y el comprobante del
 * registro de consentimientos (con cualquier base).
 *
 * Por defecto (sin `permissions`) todo se comporta como siempre: solo con
 * «Aceptar» se guarda el contexto. La base `opt_out_default` solo se honra si la
 * instancia la habilita en el servidor (`optOutDefaultEnabled`).
 */
async function trackingContext(
  request: Request,
  tracking:
    | {
        consent: boolean;
        locale: (typeof routing.locales)[number];
        permissions?: TrackingPermissions;
      }
    | undefined,
  orderId: number,
): Promise<OrderTrackingContext> {
  if (!tracking) return { consent: false };
  // Tiendas por host: un ámbito sin medición (siempre uno cerrado) no guarda ningún
  // contexto de seguimiento en el pedido (ni consentimiento, ni `_fbp`, ni IP).
  if (!measurementAllowed(currentScope())) return { consent: false };
  const base: OrderTrackingContext = {
    consent: tracking.consent,
    ...(tracking.permissions ? { permissions: tracking.permissions } : {}),
  };
  const hasPermission =
    Object.keys(effectiveTrackingPermissions(base, optOutDefaultEnabled())).length > 0;
  if (!hasPermission) return base;
  const [jar, config] = await Promise.all([cookies(), getSiteConfig()]);
  return {
    ...base,
    fbp: jar.get("_fbp")?.value,
    fbc: jar.get("_fbc")?.value,
    ip: getClientIp(request),
    userAgent: request.headers.get("user-agent") ?? undefined,
    // La URL de origen del evento, con el host de la tienda del pedido.
    sourceUrl: checkoutReturnUrl(
      configForScope(config, currentScope()).brand.url,
      tracking.locale,
      orderId,
    ),
    // Comprobante del registro de consentimientos (módulo `consent-log`): para
    // comprobar al confirmarse el pago que no se retiró entre medias.
    consentReceipt: jar.get(await requestDeviceCookieName(CONSENT_RECEIPT_COOKIE))
      ?.value,
  };
}
