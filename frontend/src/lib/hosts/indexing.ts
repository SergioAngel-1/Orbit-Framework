import type { Metadata } from "next";
import { scopeSettings } from "./map";

// ============================================================================
//  Indexación y datos estructurados de un ámbito (tiendas por host).
//
//  Un host CERRADO no se indexa nunca y no publica nada que lo asocie al sitio
//  principal ni a sus productos fuera de él:
//    - el proxy añade `X-Robots-Tag: noindex, nofollow` a cada respuesta (es la
//      garantía: vale aunque la vista olvide el `<meta>`);
//    - las vistas de la instancia usan `closedPageMetadata()` (meta `robots`
//      `noindex, nofollow`, sin Open Graph ni alternates) y consultan
//      `structuredDataAllowed()` antes de emitir JSON-LD de producto u Open Graph
//      de producto;
//    - la página de acceso responde 200 con ese mismo `noindex`.
//
//  Módulo puro (lo usan el proxy y las vistas).
// ============================================================================

/** Valor de `X-Robots-Tag` en un host cerrado. */
export const CLOSED_ROBOTS_HEADER = "noindex, nofollow";

/** ¿Es `scope` un ámbito de clase cerrada? (`null` = principal: no). */
export function isClosedScope(
  scope: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return scopeSettings(scope, env)?.class === "closed";
}

/**
 * ¿Puede una página de este ámbito emitir JSON-LD de producto y Open Graph de producto?
 * En el principal y en las tiendas, sí; en un host cerrado, nunca.
 */
export function structuredDataAllowed(
  scope: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return !isClosedScope(scope, env);
}

/**
 * Metadatos de cualquier página de un host cerrado: `noindex, nofollow`, sin Open Graph,
 * sin tarjeta social, sin alternates de idioma ni canónica (que llevaría la URL de otro
 * host). La vista puede añadir su título.
 */
export function closedPageMetadata(title?: string): Metadata {
  return {
    ...(title ? { title } : {}),
    robots: { index: false, follow: false, nocache: true },
    openGraph: null,
    twitter: null,
    alternates: null,
  };
}
