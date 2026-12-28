import "server-only";
import { headers } from "next/headers";
import { instanceServerRegistry } from "@/instance/registry.server";
import { getSiteConfig } from "@/lib/config";
import { isModuleEnabled } from "@/lib/config/modules";
import { measurementAllowed } from "@/lib/hosts/measurement";
import { currentScope } from "@/lib/hosts/scope-context";
import type { CartSource } from "@/lib/instance/types";
import { logger } from "@/lib/observability/logger";

// ============================================================================
//  Señales del carrito para el módulo `abandoned-carts`.
//
//  WordPress registra los carritos con sus propios hooks; aquí sale solo lo que
//  no puede ver, porque quien le llama es el BFF y no el navegador:
//
//   · `X-HWE-Cart-Device`: `mobile` | `desktop`. El user-agent NO se reenvía.
//   · `X-HWE-Cart-Source`: `tipo;fuente;medio;campaña`. El núcleo no tiene
//     atribución propia: la da la instancia (`instanceServerRegistry.cartSource`).
//   · `X-HWE-Cart-Event`: `checkout` | `discarded`, en una lectura del carrito
//     hecha a propósito (`storeFetch("/cart", { cartEvent })`).
//   · `X-HWE-Cart-Measured`: `1` en una tienda por host que puede medir
//     (`measurementAllowed`). WordPress no conoce el mapa de hosts: sin ella no
//     registra los carritos de esa tienda. El sitio principal no la necesita.
//
//  `storeFetch` es quien las añade, en toda mutación: ninguna ruta las calcula.
//  Con el módulo apagado no sale ninguna, y un fallo al calcularlas nunca llega
//  a la compra. La config se lee de la caché de datos de Next (la misma lectura
//  que ya hace cada mutación al completar el carrito).
// ============================================================================

export const CART_DEVICE_HEADER = "X-HWE-Cart-Device";
export const CART_SOURCE_HEADER = "X-HWE-Cart-Source";
export const CART_EVENT_HEADER = "X-HWE-Cart-Event";
export const CART_MEASURED_HEADER = "X-HWE-Cart-Measured";

/** `checkout`: se abrió el checkout. `discarded`: carrito de invitado sustituido al iniciar sesión. */
export type CartEvent = "checkout" | "discarded";

/** El módulo ignora una parte más larga; no enviarla evita además una cabecera enorme. */
const SOURCE_PART_MAX = 100;

/** ¿Se registran los carritos? Módulo encendido y, en una tienda por host, con medición. */
export async function cartSignalsEnabled(): Promise<boolean> {
  if (!measurementAllowed(currentScope())) return false;
  return isModuleEnabled(await getSiteConfig(), "abandoned-carts");
}

/** Móvil y tableta son `mobile`. Un iPad se anuncia como un Mac y cuenta como `desktop`. */
export function cartDevice(userAgent: string | null): "mobile" | "desktop" | null {
  if (!userAgent?.trim()) return null;
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent) ? "mobile" : "desktop";
}

function sourceHeader(source: CartSource): string {
  return [source.type, source.source, source.medium, source.campaign]
    .map((part) =>
      part && [...part].length <= SOURCE_PART_MAX ? encodeURIComponent(part) : "",
    )
    .join(";");
}

/** Señales de la petición del navegador en curso; vacías si no hay ninguna que mandar. */
export async function cartSignalHeaders(): Promise<Record<string, string>> {
  let request: Headers;
  try {
    request = await headers();
    if (!(await cartSignalsEnabled())) return {};
  } catch {
    // Fuera de una petición (tarea de servidor, test) o sin config: no hay nada que contar.
    return {};
  }

  const signals: Record<string, string> = {};
  if (currentScope() !== null) signals[CART_MEASURED_HEADER] = "1";
  const device = cartDevice(request.get("user-agent"));
  if (device) signals[CART_DEVICE_HEADER] = device;

  try {
    const source = await instanceServerRegistry.cartSource?.(request);
    if (source) signals[CART_SOURCE_HEADER] = sourceHeader(source);
  } catch (error) {
    logger.warn(
      {
        event: "instance.cart_source_failed",
        err: error instanceof Error ? error.message : error,
      },
      "`cartSource` de la instancia falló: el carrito se registra sin origen",
    );
  }
  return signals;
}
