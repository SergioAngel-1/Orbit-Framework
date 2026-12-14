import "server-only";
import crypto from "node:crypto";

// ============================================================================
//  Verificación de firmas HMAC-SHA256 de webhooks, en tiempo constante
//  (crypto.timingSafeEqual). Un único verificador para todos los consumidores;
//  soporta los dos esquemas usados en este proyecto: base64 sin prefijo
//  (WooCommerce) y hex con prefijo `sha256=` (HWE Control Center, y esquemas
//  estilo GitHub/Stripe).
//
//  La comparación es sobre la firma CODIFICADA tal como llega, no sobre los bytes
//  que resultan de decodificarla: `Buffer.from(firma, "hex" | "base64")` es
//  permisivo (descarta en silencio la basura final, el relleno que falta y los
//  saltos de línea), así que varias cadenas distintas pasarían por la misma firma.
// ============================================================================

export function verifyHmacSignature(
  rawBody: string,
  signature: string,
  secret: string,
  opts: { encoding: "base64" | "hex"; prefix?: string },
): boolean {
  // Con un secreto vacío HMAC sigue funcionando, y cualquiera sabría firmar:
  // sin secreto no hay verificación posible, así que falla cerrado.
  if (!secret || !signature) return false;

  let received = signature;
  if (opts.prefix) {
    if (!signature.startsWith(opts.prefix)) return false;
    received = signature.slice(opts.prefix.length);
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest(opts.encoding);

  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ============================================================================
//  Verificación de firma de webhooks de WooCommerce.
//
//  WooCommerce firma el cuerpo crudo con HMAC-SHA256 usando el secreto del
//  webhook y lo envía en base64 en la cabecera `X-WC-Webhook-Signature`.
// ============================================================================

export function verifyWooWebhook(rawBody: string, signature: string | null): boolean {
  const secret = process.env.WC_WEBHOOK_SECRET;
  if (!secret || !signature) {
    return false;
  }

  return verifyHmacSignature(rawBody, signature, secret, { encoding: "base64" });
}

// ============================================================================
//  Ping de WooCommerce.
//
//  `WC_Webhook::deliver_ping()` manda `webhook_id=<id>` (form-urlencoded) SIN
//  firma ni cabeceras `X-WC-Webhook-*`. Woo lo dispara al crear o activar el
//  webhook y, mientras `pending_delivery` siga a 1, también al guardarlo tras
//  CADA entrega correcta (`log_delivery()` → `save()` → `deliver_ping()`). Solo
//  baja esa marca con un 200: respondido con 401, el ping se repetía para siempre
//  y el BFF registraba una firma inválida unos milisegundos después de cada
//  entrega. Se reconoce de forma estricta y se responde 200 SIN efectos: no
//  revalida ni dispara nada, así que aceptarlo sin firma no abre nada.
// ============================================================================

const WOO_PING_BODY = /^webhook_id=\d{1,20}$/;

export function isWooWebhookPing(rawBody: string, headers: Headers): boolean {
  if (headers.has("x-wc-webhook-signature") || headers.has("x-wc-webhook-topic")) {
    return false;
  }
  return WOO_PING_BODY.test(rawBody.trim());
}
