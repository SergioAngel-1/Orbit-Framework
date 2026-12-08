import "server-only";
import { resolveHost, type ScopeSettings } from "./map";

// ============================================================================
//  Host de las rutas con punto (`robots.txt`, `sitemap.xml`, `llms.txt`,
//  `indexnow.txt`, `.well-known/security.txt`).
//
//  Esas rutas quedan fuera del `matcher` del proxy: cada una resuelve su host con
//  el mismo resolutor puro, a partir del `Host` (nunca de una cabecera de ámbito).
//  Con el mapa apagado, todas son `main` y nada cambia.
// ============================================================================

export type DotRouteHost =
  | { kind: "main" }
  | { kind: "unknown" }
  | { kind: "store"; scope: string; settings: ScopeSettings };

/** Clase del host de la petición para una ruta con punto. */
export function dotRouteHost(request: Request): DotRouteHost {
  const resolution = resolveHost(request.headers.get("host") ?? safeHost(request.url));
  if (!resolution.known) return { kind: "unknown" };
  if (resolution.scope === null || !("settings" in resolution)) return { kind: "main" };
  return { kind: "store", scope: resolution.scope, settings: resolution.settings };
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** ¿Es un host de clase cerrada? */
export function isClosedHost(host: DotRouteHost): boolean {
  return host.kind === "store" && host.settings.class === "closed";
}

/** 404 no indexable y sin caché (la respuesta depende del host). */
export function hostNotFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
