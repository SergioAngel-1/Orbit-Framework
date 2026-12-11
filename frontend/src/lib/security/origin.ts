import "server-only";
import { allowedOriginFor, originMatches, originRestricted } from "./origin-policy";

function hostOfUrl(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

// ============================================================================
//  Verificación de origen para endpoints de escritura (mitigación CSRF base).
//
//  Comprueba que la cabecera `Origin` (o `Referer` como respaldo) coincide con
//  ALLOWED_ORIGIN. Es una primera barrera; la protección CSRF completa con token
//  double-submit llega en la Fase 4.
// ============================================================================

/**
 * @returns true si la petición procede de un origen autorizado.
 *          Si no hay ALLOWED_ORIGIN configurado, no se restringe (dev).
 *          Una petición de escritura sin Origin ni Referer se rechaza.
 */
export function assertAllowedOrigin(request: Request): boolean {
  // Sin tiendas por host, `ALLOWED_ORIGIN`; con ellas, el origen del propio host
  // de la petición (`lib/security/origin-policy.ts`).
  if (!originRestricted()) {
    return true;
  }
  const allowed = allowedOriginFor(
    request.headers.get("host") ?? hostOfUrl(request.url),
  );

  const origin = request.headers.get("origin");
  if (origin) {
    return originMatches(origin, allowed);
  }

  // Algunos navegadores omiten Origin en ciertas peticiones; usamos Referer.
  const referer = request.headers.get("referer");
  if (referer) {
    return originMatches(referer, allowed);
  }

  // Petición de escritura sin Origin ni Referer -> no fiable.
  return false;
}
