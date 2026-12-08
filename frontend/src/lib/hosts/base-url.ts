import { scopeSettings } from "./map";

// ============================================================================
//  URL base por ámbito.
//
//  Todo lo que publica una URL absoluta (canónicas, JSON-LD, migas, sitemap,
//  URL de origen de un evento, enlaces de correo) sale de `config.brand.url`. En
//  una tienda tiene que salir de su host: `scopeOrigin` da el origen canónico del
//  ámbito (su primer host) con el esquema del sitio principal, y `configForScope`
//  devuelve la config con `brand.url` sustituida, para pasársela tal cual a los
//  constructores del núcleo (`lib/seo/builders/*`, `breadcrumbs`) sin tocarlos.
//
//  Con el ámbito principal (`null`) o el mapa apagado, todo queda igual.
// ============================================================================

/** Esquema del sitio principal (`https:` salvo que el principal sea `http:`). */
function siteProtocol(env: Record<string, string | undefined>): "http:" | "https:" {
  const raw = env.ALLOWED_ORIGIN || env.NEXT_PUBLIC_SITE_URL || "";
  try {
    return new URL(raw).protocol === "http:" ? "http:" : "https:";
  } catch {
    return "https:";
  }
}

/** Origen canónico de un ámbito de tienda, o `null` para el principal. */
export function scopeOrigin(
  scope: string | null,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const settings = scopeSettings(scope, env);
  const host = settings?.hosts[0];
  return host ? `${siteProtocol(env)}//${host}` : null;
}

/** La config con `brand.url` apuntando al host del ámbito (igual en el principal). */
export function configForScope<T extends { brand: { url: string } }>(
  config: T,
  scope: string | null,
  env: Record<string, string | undefined> = process.env,
): T {
  const origin = scopeOrigin(scope, env);
  if (!origin) return config;
  return { ...config, brand: { ...config.brand, url: origin } };
}
