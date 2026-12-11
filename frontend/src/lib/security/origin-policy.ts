import { hostMapFromEnv, normalizeHost, resolveHost } from "@/lib/hosts/map";

// ============================================================================
//  Origen permitido para las escrituras del BFF y las URLs de retorno de pago.
//
//  Sin tiendas por host, el de siempre: `ALLOWED_ORIGIN` (un único origen exacto).
//  Con el mapa (`HWE_HOSTS`), el origen permitido es el DEL PROPIO HOST de la
//  petición, si está en el mapa (con el esquema de `ALLOWED_ORIGIN`): una tienda
//  solo acepta escrituras desde sí misma, no desde el principal ni desde otra.
//  Un host fuera del mapa no tiene origen permitido (todo se bloquea).
//
//  Módulo puro (lo usa el proxy en edge).
// ============================================================================

/** ¿Hay restricción de origen? (Sin `ALLOWED_ORIGIN` ni mapa, desarrollo: no.) */
export function originRestricted(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return !!env.ALLOWED_ORIGIN || hostMapFromEnv(env).enabled;
}

/** Origen permitido para una petición a `rawHost`, o `null` si ninguno. */
export function allowedOriginFor(
  rawHost: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!hostMapFromEnv(env).enabled) return env.ALLOWED_ORIGIN || null;
  const resolution = resolveHost(rawHost, env);
  const host = (rawHost ?? "").trim().toLowerCase();
  if (!resolution.known || !normalizeHost(host)) return null;
  let protocol = "https:";
  try {
    if (env.ALLOWED_ORIGIN && new URL(env.ALLOWED_ORIGIN).protocol === "http:") {
      protocol = "http:";
    }
  } catch {
    /* ALLOWED_ORIGIN mal formado: lo señala la guarda de arranque */
  }
  return `${protocol}//${host}`;
}

/** ¿Coincide `origin` (o el de la URL de `referer`) con el permitido? */
export function originMatches(candidate: string, allowed: string | null): boolean {
  if (!allowed) return false;
  try {
    return new URL(candidate).origin === new URL(allowed).origin;
  } catch {
    return false;
  }
}
