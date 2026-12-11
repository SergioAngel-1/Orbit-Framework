import { buildContentSecurityPolicy } from "../../../csp-policy.mjs";
import { cspExtraHosts } from "../../../csp-extra-hosts.mjs";

// ============================================================================
//  CSP de un host CERRADO (tiendas por host): la misma política que el resto del
//  sitio pero SIN ningún origen de analítica (ni GA4/GTM, ni Meta, ni TikTok…).
//  Es la segunda barrera: aunque una vista cargara un script de medición por
//  error, el navegador no podría descargarlo ni enviarle nada. La pone el proxy en
//  cada respuesta del host cerrado; los recursos que no pasan por el proxy los
//  cubre el sitio de Caddy de la tienda.
// ============================================================================

let cached: string | null = null;

function wordpressOrigin(env: Record<string, string | undefined>): string {
  try {
    return new URL(env.WORDPRESS_PUBLIC_URL ?? "http://localhost:8080").origin;
  } catch {
    return "http://localhost:8080";
  }
}

/** Valor de `Content-Security-Policy` en un host cerrado. */
export function closedHostCsp(
  env: Record<string, string | undefined> = process.env,
): string {
  if (cached !== null && env === process.env) return cached;
  const value = buildContentSecurityPolicy({
    isProd: env.NODE_ENV === "production",
    wordpressOrigin: wordpressOrigin(env),
    analytics: {},
    extra: cspExtraHosts(env),
  });
  if (env === process.env) cached = value;
  return value;
}
