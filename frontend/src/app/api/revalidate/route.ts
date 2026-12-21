import {
  INTERNAL_SIGNATURE_HEADER,
  internalLegacyAccepted,
  verifyInternalSignature,
  warnLegacy,
} from "@/lib/security/internal-secret";
import { NextResponse, after } from "next/server";
import {
  BodyTooLarge,
  MAX_WEBHOOK_BODY_BYTES,
  bodyTooLarge,
  readTextBody,
} from "@/lib/api/body";
import { revalidateTag } from "next/cache";
import { clearPaymentSettingsCache } from "@/lib/payments/credentials";
import {
  clearSentryDsnCache,
  refreshServerSentryDsn,
} from "@/lib/observability/sentry-server-dsn";
import {
  isWooWebhookPing,
  verifyHmacSignature,
  verifyWooWebhook,
} from "@/lib/security/webhook";
import { rateLimit } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/http/request-ip";
import { logger } from "@/lib/observability/logger";
import { instanceRegistry } from "@/instance/registry";
import { notifyProductChange } from "@/lib/seo/indexnow";

export const dynamic = "force-dynamic";

/**
 * Tags del núcleo: config, entradas del blog, menús, catálogo (`products`, que
 * WooCommerce invalida por su webhook y WordPress por esta vía al editar la traducción
 * de una categoría) y los de los módulos del framework (banners, site-reviews…; cada
 * plugin de módulo registra el suyo en WordPress con `hwe_revalidation_tags`). La
 * instancia añade los suyos en `instanceRegistry.revalidationTags`.
 */
const CORE_HWE_TAGS = [
  "site-config",
  "banners",
  "posts",
  "menus",
  "products",
  "site-reviews",
  "coupons",
  "geo",
  "shipping",
  "landings",
  "memberships",
] as const;

/**
 * Valor de `tag` que pide TODAS las etiquetas conocidas (núcleo + instancia). Lo
 * manda `backend/scripts/warm-cache.sh` tras un despliegue: el build se hace sin
 * WordPress y las páginas prerenderizadas salen vacías pero «frescas» durante su
 * ventana de revalidación; un GET no las regenera. Solo por la rama HWE (firmada).
 */
export const ALL_HWE_TAGS = "*";

function knownHweTags(): string[] {
  return [
    ...new Set<string>([
      ...CORE_HWE_TAGS,
      ...instanceRegistry.revalidationTags.filter((t) => typeof t === "string"),
    ]),
  ];
}

export function resolveHweTag(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const tag = (raw as Record<string, unknown>).tag;
  if (tag === undefined) return "site-config";
  if (typeof tag !== "string") return null;
  return knownHweTags().includes(tag) ? tag : null;
}

/**
 * Como `resolveHweTag`, pero en lista: `{"tag":"*"}` se expande a todas las
 * etiquetas conocidas. Lo demás se resuelve como en `resolveHweTag` (null si no vale).
 */
export function resolveHweTags(raw: unknown): string[] | null {
  if (
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).tag === ALL_HWE_TAGS
  ) {
    return knownHweTags();
  }
  const tag = resolveHweTag(raw);
  return tag === null ? null : [tag];
}

// ============================================================================
//  POST /api/revalidate
//  Acepta dos tipos de webhook:
//
//  1. WooCommerce (x-wc-webhook-signature)
//     → invalida el tag "products" (catálogo ISR)
//
//  2. HWE Control Center (firma interna, `X-HWE-Internal-Signature`)
//     → invalida el tag pedido (`{"tag":"…"}`; sin tag, "site-config"), o
//       todas las conocidas con `{"tag":"*"}` (calentado tras un despliegue).
//     Firma interna con hora (`lib/security/internal-secret.ts`); hasta la v2.21.0
//     vale también la antigua `x-hwe-signature` (HMAC del cuerpo, sin hora).
// ============================================================================

function verifyHweSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.HWE_REVALIDATION_SECRET;
  if (!signature || !secret) return false;
  return verifyHmacSignature(rawBody, signature, secret, {
    encoding: "hex",
    prefix: "sha256=",
  });
}

/**
 * Peticiones por ventana y por IP. Va ANTES de leer el cuerpo y de verificar la
 * firma: sin él, cualquiera podía martillear el endpoint (HMAC + log por petición)
 * sin coste. El techo es el de los demás webhooks de WooCommerce (120/min) y no más
 * bajo porque una importación o edición masiva de productos dispara un
 * `product.updated` por producto desde la misma IP del WordPress.
 */
const REVALIDATE_LIMIT = 120;
const REVALIDATE_WINDOW_SECONDS = 60;

export async function POST(request: Request) {
  const rl = await rateLimit(
    `revalidate:${getClientIp(request)}`,
    REVALIDATE_LIMIT,
    REVALIDATE_WINDOW_SECONDS,
  );
  if (!rl.success) {
    logger.warn({ event: "revalidate.rate_limited" }, "Rate-limit en /api/revalidate");
    return NextResponse.json(
      { error: "Demasiadas solicitudes." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  // Cuerpo CRUDO con tope: las dos firmas se calculan sobre estos bytes, pero
  // nunca se materializa más de `MAX_WEBHOOK_BODY_BYTES` (413 si se pasa).
  let rawBody: string;
  try {
    rawBody = await readTextBody(request, MAX_WEBHOOK_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    throw error;
  }

  // ── Rama 1: revalidación de configuración del plugin ─────────────────────
  // La firma interna (con hora, sobre método, ruta y cuerpo) y, durante la transición
  // (hasta la v2.21.0), la antigua `X-HWE-Signature` (solo el cuerpo: repetible siempre).
  const internalSigned = request.headers.has(INTERNAL_SIGNATURE_HEADER);
  const hweSignature = request.headers.get("x-hwe-signature");
  if (internalSigned || hweSignature !== null) {
    const valid = internalSigned
      ? verifyInternalSignature(request, rawBody) === "timed"
      : internalLegacyAccepted() && verifyHweSignature(rawBody, hweSignature);
    if (valid && !internalSigned) warnLegacy();
    if (!valid) {
      logger.warn(
        { event: "revalidate.invalid_hwe_signature" },
        "Firma HWE de webhook inválida",
      );
      return NextResponse.json(
        { error: "Firma de webhook inválida." },
        { status: 401 },
      );
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = null;
    }
    const tags = resolveHweTags(parsed);
    const all = (parsed as { tag?: unknown } | null)?.tag === ALL_HWE_TAGS;
    if (tags === null) {
      return NextResponse.json(
        { error: "Tag de revalidación no soportado." },
        { status: 400 },
      );
    }
    // Next 16: revalidateTag requiere un perfil de cacheLife. "max" marca el
    // tag como obsoleto y revalida en segundo plano (stale-while-revalidate),
    // acorde al modelo ISR + webhook de esta plantilla.
    for (const tag of tags) revalidateTag(tag, "max");
    // Guardar el Control Center cambia también la pasarela y sus credenciales,
    // que viven en memoria del proceso (nunca en la Data Cache): se olvidan.
    if (tags.includes("site-config")) {
      clearPaymentSettingsCache();
      // El DSN de Sentry también vive en memoria: se olvida y se relee ya, para que
      // el túnel, `GET /monitoring` y el SDK del servidor sigan al panel sin esperar.
      clearSentryDsnCache();
      void refreshServerSentryDsn();
    }
    if (!all) {
      const [tag] = tags;
      logger.info({ event: "revalidate.hwe", tag }, "Tag HWE revalidado");
      return NextResponse.json({ revalidated: true, tag, now: Date.now() });
    }
    logger.info(
      { event: "revalidate.hwe_all", tags },
      "Todas las etiquetas HWE revalidadas",
    );
    return NextResponse.json({
      revalidated: true,
      tag: ALL_HWE_TAGS,
      tags,
      now: Date.now(),
    });
  }

  // ── Rama 2: revalidación del catálogo WooCommerce ────────────────────────
  // El ping de Woo (sin firma, `webhook_id=N`) se contesta 200 sin efectos: si no,
  // Woo lo repite tras cada entrega (ver `isWooWebhookPing`).
  if (isWooWebhookPing(rawBody, request.headers)) {
    logger.info({ event: "revalidate.wc_ping" }, "Ping de webhook de WooCommerce");
    return NextResponse.json({ ping: true });
  }
  const wcSignature = request.headers.get("x-wc-webhook-signature");
  if (!verifyWooWebhook(rawBody, wcSignature)) {
    logger.warn(
      { event: "revalidate.invalid_wc_signature" },
      "Firma WC de webhook inválida",
    );
    return NextResponse.json({ error: "Firma de webhook inválida." }, { status: 401 });
  }
  revalidateTag("products", "max");
  // IndexNow (si hay `INDEXNOW_KEY`): la ficha cambiada se anuncia después de
  // responder, para no alargar el webhook de WooCommerce.
  after(() => notifyProductChange(rawBody));
  logger.info({ event: "revalidate.products" }, "Catálogo de productos revalidado");
  return NextResponse.json({ revalidated: true, tag: "products", now: Date.now() });
}
