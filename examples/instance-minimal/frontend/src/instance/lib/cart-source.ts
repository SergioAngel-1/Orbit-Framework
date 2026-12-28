import type { CartSource } from "@/lib/instance/types";

/**
 * Origen del carrito para el módulo `abandoned-carts` (contrato 2.11).
 *
 * El núcleo no tiene atribución propia: la instancia guarda la suya. Aquí, una cookie
 * `example_source` con `tipo|fuente` que el sitio escribe SOLO tras aceptar la medición: sin
 * cookie no hay consentimiento (o no hay origen) y se devuelve `null`.
 */
export function exampleCartSource(headers: Headers): CartSource | null {
  const cookie = /(?:^|;\s*)example_source=([^;]*)/.exec(
    headers.get("cookie") ?? "",
  );
  const [type, source] = decodeURIComponent(cookie?.[1] ?? "").split("|");
  return type ? { type, source } : null;
}
