import { SCOPE_ID_PATTERN, scopeSettings } from "./map";

// ============================================================================
//  Medición por ámbito (tiendas por host).
//
//  `measurementAllowed(scope)`: ¿puede este ámbito medir? El principal, sí (como
//  siempre); una tienda, según su `measurement` (por defecto sí); una de clase
//  cerrada, NUNCA. Lo consultan:
//    - el servidor: la compra a Meta (CAPI), el contexto de seguimiento que guarda
//      el checkout, el aviso externo de pedidos y Sentry;
//    - la instancia: su proveedor de analítica y su banner (en el navegador).
//  `orderScope(order)` lee el ámbito que WordPress añade a cada pedido de la REST y
//  de los webhooks (`hwe_scope`, `hwe-scope-data.php`).
//
//  Módulo puro.
// ============================================================================

/** ¿Puede medir el ámbito? `null` = principal. */
export function measurementAllowed(
  scope: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (scope === null) return true;
  const settings = scopeSettings(scope, env);
  // Un ámbito que no está en el mapa (o el mapa apagado con pedidos marcados): no se
  // mide. Falla cerrado: medir de más es lo que no tiene arreglo.
  return settings ? settings.measurement : false;
}

/** Ámbito de un pedido de la REST o de un webhook (`null` = principal). */
export function orderScope(order: unknown): string | null {
  if (typeof order !== "object" || order === null) return null;
  const value = (order as { hwe_scope?: unknown }).hwe_scope;
  return typeof value === "string" && SCOPE_ID_PATTERN.test(value) ? value : null;
}
