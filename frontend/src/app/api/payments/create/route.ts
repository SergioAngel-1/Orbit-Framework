import "@/lib/payments/providers"; // efecto secundario: registra las pasarelas
import { NextResponse } from "next/server";
import { BodyTooLarge, bodyTooLarge, readJsonBody } from "@/lib/api/body";
import { guardMutation } from "@/lib/api/guard";
import { handleApiError } from "@/lib/api/errors";
import { getSession } from "@/lib/auth/session";
import { canAccessOrder } from "@/lib/checkout/order-access";
import { readGuestOrderCredential } from "@/lib/checkout/guest-order-cookie";
import { createPaymentSchema, isAllowedReturnUrl } from "@/lib/validation/payments";
import { hostMapFromEnv } from "@/lib/hosts/map";
import { allowedOriginFor } from "@/lib/security/origin-policy";
import { getActiveProvider } from "@/lib/payments/registry";
import { getOrder, isOrderPaid, toMinorUnits } from "@/lib/payments/orders";
import {
  ORDER_IDENTITY_META,
  hasDocument,
  identityFromMeta,
} from "@/lib/customer/identity";
import type { WooOrder } from "@/types/woocommerce";
import { logger } from "@/lib/observability/logger";
import { getSiteConfig } from "@/lib/config";
import { whatsAppOnlyBlock } from "@/lib/payments/whatsapp-only-guard";
import {
  ONLINE_PAYMENT_METHOD,
  enabledPaymentChoices,
} from "@/lib/payments/checkout-options";
import { withHostScope } from "@/lib/hosts/route";

export const dynamic = "force-dynamic";

/**
 * POST /api/payments/create
 * Inicia el cobro de un pedido ya creado (estado pending) con la pasarela
 * activa. Devuelve `redirectUrl`/`widget` para que la UI lleve al usuario al
 * checkout alojado. El cobro NO se confirma aquí: lo hace el webhook firmado.
 *
 * Autorización (anti-IDOR, `canAccessOrder`): el pedido es del usuario con
 * sesión, o de un invitado que presenta la credencial (id + `order_key`) que el
 * checkout dejó en su cookie. El checkout es agnóstico: no sabe qué pasarela
 * hay detrás.
 *
 * Con «Únicamente pagos por WhatsApp» encendido responde 409
 * `{ error, reason: "whatsapp_only" }` sin cobrar nada (`whatsAppOnlyBlock`).
 */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "payments", limit: 10, windowSeconds: 60 },
  });
  if (blocked) return blocked;

  // «Únicamente pagos por WhatsApp»: no se cobra nada (409, falla cerrado).
  const closed = whatsAppOnlyBlock(await getSiteConfig(), "payments.create");
  if (closed) return closed;

  try {
    const session = await getSession();
    const guest = await readGuestOrderCredential();
    if (!session && !guest) throw new Error("UNAUTHENTICATED");

    let body: unknown;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      if (error instanceof BodyTooLarge) return bodyTooLarge();
      logger.warn(
        { event: "payments.create.invalid_json" },
        "JSON inválido en payments.create",
      );
      return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
    }

    const parsed = createPaymentSchema.safeParse(body);
    if (!parsed.success) {
      logger.warn(
        { event: "payments.create.validation_error" },
        "Validación fallida en payments.create",
      );
      return NextResponse.json(
        { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
        { status: 422 },
      );
    }

    const { reference, returnUrl } = parsed.data;

    // Tiendas por host: la URL de retorno tiene que ser del propio host de la petición.
    const hostOrigin = hostMapFromEnv().enabled
      ? allowedOriginFor(request.headers.get("host"))
      : null;
    if (
      hostMapFromEnv().enabled &&
      returnUrl &&
      !isAllowedReturnUrl(returnUrl, hostOrigin)
    ) {
      return NextResponse.json(
        {
          error: "Datos inválidos.",
          details: { returnUrl: ["La URL de retorno debe apuntar a este sitio."] },
        },
        { status: 422 },
      );
    }

    // El pedido debe existir y ser de quien lo pide.
    const order = await getOrder(reference);
    if (!canAccessOrder(order, { userId: session?.userId, guest })) {
      logger.warn(
        {
          event: "payments.create.idor_attempt",
          reference,
          userId: session?.userId ?? null,
          guest: Boolean(guest),
        },
        "Intento de IDOR en payments.create",
      );
      return NextResponse.json({ error: "No encontrado." }, { status: 404 });
    }

    // Solo un pedido de pago en línea se cobra en la pasarela: el efectivo se
    // paga al recibirlo y el de WhatsApp con el link que envía la tienda. El
    // checkout no llama aquí con esos medios; esto cierra la puerta a una
    // petición manual. Tampoco si el pago en línea está apagado en el panel.
    if (order.payment_method !== ONLINE_PAYMENT_METHOD) {
      logger.warn(
        {
          event: "payments.create.not_online",
          reference,
          paymentMethod: order.payment_method,
        },
        "Cobro en pasarela de un pedido que no es de pago en línea",
      );
      return NextResponse.json(
        { error: "Este pedido no se paga en línea." },
        { status: 409 },
      );
    }
    if (!enabledPaymentChoices(await getSiteConfig()).includes("online")) {
      return NextResponse.json(
        { error: "El pago en línea no está disponible." },
        { status: 409 },
      );
    }

    // Si ya está pagado, no reiniciamos un cobro: el flujo es idempotente.
    if (isOrderPaid(order)) {
      logger.info(
        { event: "payments.create.already_paid", reference },
        "Pedido ya pagado, cobro omitido",
      );
      return NextResponse.json({ mode: "none", alreadyPaid: true }, { status: 200 });
    }

    // Pasarela del Control Center (o `PAYMENT_PROVIDER`); 503 si no hay ninguna.
    const provider = await getActiveProvider();
    const effectiveReturnUrl =
      returnUrl ||
      (hostOrigin ? new URL("/checkout/return", hostOrigin).toString() : null) ||
      process.env.NEXT_PUBLIC_PAYMENT_RETURN_URL ||
      new URL("/checkout/return", request.url).toString();

    const result = await provider.createCheckout({
      reference,
      amountMinor: toMinorUnits(order.total),
      currency: order.currency,
      customer: {
        email: order.billing.email ?? "",
        fullName:
          `${order.billing.first_name ?? ""} ${order.billing.last_name ?? ""}`.trim(),
        phone: order.billing.phone,
        document: orderDocument(order),
      },
      returnUrl: effectiveReturnUrl,
      metadata: { order_id: reference },
    });

    logger.info(
      { event: "payments.create.success", reference, provider: provider.id },
      "Checkout de pago creado",
    );
    return NextResponse.json({ provider: provider.id, ...result }, { status: 200 });
  } catch (error) {
    logger.error(
      {
        event: "payments.create.error",
        err: error instanceof Error ? error.message : error,
      },
      "Error en payments.create",
    );
    return handleApiError(error);
  }
}

/** Documento que el checkout dejó en el pedido (módulo `customer-identity`); los anteriores no lo traen. */
function orderDocument(order: WooOrder) {
  const identity = identityFromMeta(order.meta_data, ORDER_IDENTITY_META);
  return hasDocument(identity)
    ? { type: identity.documentType, number: identity.documentNumber }
    : undefined;
}
