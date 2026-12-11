import { robotsResponse } from "@/app/_robots/build";
import { dotRouteHost, hostNotFound } from "@/lib/hosts/dot-routes";

// /robots.txt: ver `_robots/build.ts`.
//
// Dinámico a propósito: la guarda `HWE_NOINDEX` se lee EN EJECUCIÓN (la misma imagen
// sirve staging y producción), y un robots.txt estático la hornearía en el build. Es
// barato —la config va por la Data Cache— y el CDN lo sigue cacheando (`s-maxage`).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  // Tiendas por host: un host fuera del mapa no tiene robots.txt.
  const host = dotRouteHost(request);
  if (host.kind === "unknown") return hostNotFound();
  return robotsResponse({ host });
}
