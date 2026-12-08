import { routing } from "@/i18n/routing";
import { buildLlmsTxt, llmsResponse } from "@/app/_llms/build";
import { dotRouteHost, hostNotFound } from "@/lib/hosts/dot-routes";
import { runWithScope } from "@/lib/hosts/scope-context";

// /llms.txt del locale canónico. Los demás idiomas viven en
// `app/[locale]/llms.txt/route.ts`; todos comparten `buildLlmsTxt`.
export const runtime = "nodejs";
// Dinámico a propósito: un ISR se prerenderiza en el build de la imagen, que corre SIN
// WordPress, y servía el resultado degradado (vacío / 404) hasta una hora tras cada
// despliegue. Los datos van por la Data Cache con sus tags y el CDN cachea la respuesta
// (`s-maxage`), así que pedirlo en cada petición es barato.
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  // Tiendas por host: cerrado, desconocido o tienda sin `llms` → 404.
  const host = dotRouteHost(request);
  if (host.kind === "unknown") return hostNotFound();
  if (host.kind === "store") {
    if (host.settings.class === "closed" || !host.settings.llms) return hostNotFound();
    const scoped = await runWithScope(host.scope, () =>
      buildLlmsTxt(routing.defaultLocale),
    );
    if (scoped === null) return hostNotFound();
    return llmsResponse(scoped);
  }
  const body = await buildLlmsTxt(routing.defaultLocale);
  if (body === null) return new Response("Not found", { status: 404 });
  return llmsResponse(body);
}
