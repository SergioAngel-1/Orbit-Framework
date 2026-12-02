// ============================================================================
//  Contexto de medición que se guarda EN EL PEDIDO al crearlo, para que la
//  compra se pueda enviar desde el servidor (Conversions API de Meta) cuando
//  la pasarela la confirme — minutos u horas después, sin el navegador.
//
//  Lo que se guarda depende del PERMISO de medición por servicio de servidor.
//  Por defecto el núcleo es opt-in estricto: solo con «Aceptar» (`consent`) se
//  guardan las cookies del píxel (`_fbp`, `_fbc`), la IP y el navegador del
//  comprador y la URL de gracias del idioma en que compró (`event_source_url`);
//  sin aceptación solo queda constancia de que NO se aceptó.
//
//  Una instancia puede declarar, SOLO si lo habilita en el servidor
//  (`optOutDefaultEnabled`), un modelo opt-out por jurisdicción para algún
//  servicio: activo hasta que la persona lo rechace. El permiso lleva su BASE
//  (`opt_in` = la persona aceptó; `opt_out_default` = sin decisión, bajo un
//  modelo opt-out declarado por la instancia). Sin permiso, no se envía.
//
//  Order meta con `_` delante: WooCommerce no la enseña como campo
//  personalizado ni la devuelve la Store API. Puro: lo usan la ruta de
//  checkout (escritura) y el envío de la compra (lectura).
// ============================================================================

import { isConsentReceipt } from "./consent-record";

export const ORDER_TRACKING_META = {
  consent: "_hwe_tracking_consent",
  /** Permiso por servicio de servidor y su base (JSON acotado). Ver abajo. */
  permissions: "_hwe_tracking_permissions",
  fbp: "_hwe_fbp",
  fbc: "_hwe_fbc",
  ip: "_hwe_client_ip",
  userAgent: "_hwe_client_user_agent",
  sourceUrl: "_hwe_event_source_url",
  /**
   * Comprobante del registro de consentimientos del dispositivo que compró
   * (cookie `hwe_consent`, módulo `consent-log`): el envío lo usa para
   * comprobar que la persona no RETIRÓ el consentimiento entre el checkout y la
   * confirmación del pago.
   */
  consentReceipt: "_hwe_consent_receipt",
  /** Marca de «compra ya enviada por la Conversions API» (la pone el envío). */
  capiPurchaseSent: "_hwe_meta_capi_purchase_sent",
} as const;

/**
 * Servicios de medición que se envían DESDE EL SERVIDOR (hoy solo Meta, por la
 * Conversions API). El tipo admite más, pero no hay otros: ni GA4 por servidor
 * ni TikTok se envían así en el núcleo.
 */
export const SERVER_TRACKING_SERVICES = ["meta"] as const;
export type ServerTrackingService = (typeof SERVER_TRACKING_SERVICES)[number];

export function isServerTrackingService(
  value: unknown,
): value is ServerTrackingService {
  return SERVER_TRACKING_SERVICES.includes(value as ServerTrackingService);
}

/**
 * Base del permiso de un servicio de servidor:
 * - `opt_in`: la persona aceptó (el modelo de siempre).
 * - `opt_out_default`: sin decisión, bajo un modelo opt-out que la instancia
 *   declara y habilita en el servidor. Sin esa habilitación no se honra.
 */
export const TRACKING_PERMISSION_BASES = ["opt_in", "opt_out_default"] as const;
export type TrackingPermissionBasis = (typeof TRACKING_PERMISSION_BASES)[number];

export function isTrackingPermissionBasis(
  value: unknown,
): value is TrackingPermissionBasis {
  return TRACKING_PERMISSION_BASES.includes(value as TrackingPermissionBasis);
}

/** Permiso por servicio de servidor. Un servicio ausente = sin permiso. */
export type TrackingPermissions = Partial<
  Record<ServerTrackingService, TrackingPermissionBasis>
>;

export interface OrderTrackingContext {
  /** El comprador aceptó las cookies de medición al comprar. */
  consent: boolean;
  /**
   * Permiso por servicio de servidor. Si no viene, se DERIVA de `consent`
   * (`accepted` → `{ meta: "opt_in" }`), que es el comportamiento de siempre.
   */
  permissions?: TrackingPermissions;
  fbp?: string;
  fbc?: string;
  ip?: string;
  userAgent?: string;
  sourceUrl?: string;
  consentReceipt?: string;
}

type MetaEntry = { key: string; value: string };

const MAX_LENGTH = 512;

/**
 * ¿Acepta la instancia la base `opt_out_default` en el servidor? Es la puerta
 * que mantiene el núcleo en opt-in estricto salvo configuración explícita: sin
 * ella, un permiso `opt_out_default` recibido se trata como sin permiso.
 *
 * Es un interruptor del servidor (nunca `NEXT_PUBLIC_`): la postura legal la
 * decide el despliegue, no el navegador, que siempre es el lado menos estricto.
 * Variable de entorno `HWE_TRACKING_OPT_OUT_DEFAULT` (como el resto de la
 * configuración operativa `HWE_*`); vacía o falsa = opt-in estricto.
 */
export function optOutDefaultEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.HWE_TRACKING_OPT_OUT_DEFAULT?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

/**
 * Permisos EFECTIVOS: la lista blanca de servicios conocidos, con la base
 * saneada y con `opt_out_default` descartado si la instancia no lo habilita.
 * Si el contexto no trae `permissions`, se derivan de `consent`.
 */
export function effectiveTrackingPermissions(
  ctx: Pick<OrderTrackingContext, "consent" | "permissions">,
  optOutDefault: boolean,
): TrackingPermissions {
  const source: TrackingPermissions =
    ctx.permissions !== undefined
      ? ctx.permissions
      : ctx.consent
        ? { meta: "opt_in" }
        : {};
  const result: TrackingPermissions = {};
  for (const service of SERVER_TRACKING_SERVICES) {
    const basis = source[service];
    if (!isTrackingPermissionBasis(basis)) continue;
    if (basis === "opt_out_default" && !optOutDefault) continue;
    result[service] = basis;
  }
  return result;
}

/**
 * La base con la que un servicio de servidor tiene permiso, o `null` si no lo
 * tiene (considerando el interruptor de `opt_out_default`).
 */
export function serverTrackingPermission(
  ctx: Pick<OrderTrackingContext, "consent" | "permissions">,
  service: ServerTrackingService,
  optOutDefault: boolean,
): TrackingPermissionBasis | null {
  return effectiveTrackingPermissions(ctx, optOutDefault)[service] ?? null;
}

/**
 * `_fbp` = `fb.1.<ms>.<aleatorio>` y `_fbc` = `fb.1.<ms>.<fbclid>`. Son
 * cookies que escribe un script de terceros en el navegador: se guardan solo
 * si tienen esa forma, para no meter en el pedido lo que venga en su lugar.
 */
export function isValidFbCookie(value: string | undefined): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_LENGTH &&
    /^fb\.\d\.\d+\.[^\s;,]+$/.test(value)
  );
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, MAX_LENGTH) : undefined;
}

/** JSON acotado del permiso efectivo (lista blanca); vacío = no se escribe. */
function serializePermissions(permissions: TrackingPermissions): string | null {
  const entries: TrackingPermissions = {};
  for (const service of SERVER_TRACKING_SERVICES) {
    const basis = permissions[service];
    if (isTrackingPermissionBasis(basis)) entries[service] = basis;
  }
  if (Object.keys(entries).length === 0) return null;
  const json = JSON.stringify(entries);
  return json.length <= MAX_LENGTH ? json : null;
}

/**
 * Lee el permiso guardado. `undefined` = no hay meta de permisos (pedido
 * anterior: deriva del `consent`); `{}` = meta presente pero corrupta, con un
 * valor/servicio desconocido o vacía = SIN permiso (no se deriva).
 */
function parseStoredPermissions(
  raw: string | undefined,
): TrackingPermissions | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > MAX_LENGTH) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const record = data as Record<string, unknown>;
  const result: TrackingPermissions = {};
  for (const service of SERVER_TRACKING_SERVICES) {
    const basis = record[service];
    if (isTrackingPermissionBasis(basis)) result[service] = basis;
  }
  return result;
}

/**
 * El `meta_data` de wc/v3 que guarda el contexto de medición del pedido.
 *
 * - `_hwe_tracking_consent` es `accepted`/`declined` según `consent`, exactamente
 *   como siempre (un permiso solo publicitario sin aceptación general → `declined`).
 * - Si el contexto trae el campo `permissions`, se escribe `_hwe_tracking_permissions`
 *   con el permiso efectivo. Si NO lo trae, no se escribe nada nuevo: el pedido
 *   guarda exactamente lo de antes (compatibilidad byte a byte).
 * - Las cookies del píxel, la IP, el navegador, la URL de gracias y el comprobante
 *   se guardan si ALGÚN servicio de servidor tiene permiso (con cualquier base).
 */
export function orderTrackingMetaData(
  ctx: OrderTrackingContext,
  optOutDefault = false,
): MetaEntry[] {
  const entries: MetaEntry[] = [
    { key: ORDER_TRACKING_META.consent, value: ctx.consent ? "accepted" : "declined" },
  ];

  const permissions = effectiveTrackingPermissions(ctx, optOutDefault);
  const hasPermission = Object.keys(permissions).length > 0;

  // El meta de permisos solo aparece cuando el contexto trae el campo nuevo.
  if (ctx.permissions !== undefined) {
    const value = serializePermissions(permissions);
    if (value) entries.push({ key: ORDER_TRACKING_META.permissions, value });
  }

  if (!hasPermission) return entries;

  const add = (key: string, value: string | undefined) => {
    if (value) entries.push({ key, value });
  };
  add(ORDER_TRACKING_META.fbp, isValidFbCookie(ctx.fbp) ? ctx.fbp : undefined);
  add(ORDER_TRACKING_META.fbc, isValidFbCookie(ctx.fbc) ? ctx.fbc : undefined);
  const ip = clean(ctx.ip);
  add(ORDER_TRACKING_META.ip, ip === "unknown" ? undefined : ip);
  add(ORDER_TRACKING_META.userAgent, clean(ctx.userAgent));
  add(ORDER_TRACKING_META.sourceUrl, clean(ctx.sourceUrl));
  add(
    ORDER_TRACKING_META.consentReceipt,
    isConsentReceipt(ctx.consentReceipt) ? ctx.consentReceipt : undefined,
  );
  return entries;
}

/** Lee el contexto del `meta_data` de wc/v3. Sin constancia = sin consentimiento. */
export function readOrderTracking(
  metaData: ReadonlyArray<{ key: string; value: unknown }> | undefined,
): OrderTrackingContext {
  const get = (key: string): string | undefined => {
    const value = metaData?.find((entry) => entry.key === key)?.value;
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  return {
    consent: get(ORDER_TRACKING_META.consent) === "accepted",
    // Sin meta de permisos (pedido anterior) se queda `undefined` y los permisos
    // se derivan del `consent` al interpretarlos (`effectiveTrackingPermissions`).
    permissions: parseStoredPermissions(get(ORDER_TRACKING_META.permissions)),
    fbp: get(ORDER_TRACKING_META.fbp),
    fbc: get(ORDER_TRACKING_META.fbc),
    ip: get(ORDER_TRACKING_META.ip),
    userAgent: get(ORDER_TRACKING_META.userAgent),
    sourceUrl: get(ORDER_TRACKING_META.sourceUrl),
    consentReceipt: get(ORDER_TRACKING_META.consentReceipt),
  };
}
