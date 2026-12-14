import {
  buildSitemapEntries,
  scopedSitemapSegments,
  sitemapClosed,
} from "@/app/_sitemap/entries";
import { dotRouteHost, hostNotFound } from "@/lib/hosts/dot-routes";
import { runWithScope } from "@/lib/hosts/scope-context";
import { sitemapXml, xmlResponse } from "@/app/_sitemap/xml";
import { SITEMAP_SEGMENTS, type SitemapSegment } from "@/lib/seo/sitemap-segments";

// ============================================================================
//  /sitemap/<segmento>.xml — un fichero por tipo de contenido.
//
//  El parámetro llega con la extensión (`catalogo.xml`) para que la URL sea la
//  que un buscador espera de un sitemap. Un segmento que no esté declarado en
//  `SITEMAP_SEGMENTS` es 404, no un `<urlset>` vacío: un fichero válido y
//  vacío en una URL inventada es exactamente lo que hace que nadie se entere
//  de que el índice apunta a donde no debe.
// ============================================================================

export const runtime = "nodejs";
// Dinámico a propósito: un ISR se prerenderiza en el build de la imagen, que corre SIN
// WordPress, y servía el resultado degradado (vacío / 404) hasta una hora tras cada
// despliegue. Los datos van por la Data Cache con sus tags y el CDN cachea la respuesta
// (`s-maxage`), así que pedirlo en cada petición es barato.
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ segmento: string }> },
): Promise<Response> {
  // Tiendas por host: igual que el índice (cerrado, desconocido o sin sitemap → 404).
  const host = dotRouteHost(request);
  if (host.kind === "unknown") return hostNotFound();
  if (
    host.kind === "store" &&
    (host.settings.class === "closed" || !host.settings.sitemap)
  ) {
    return hostNotFound();
  }

  const { segmento } = await params;
  const nombre = segmento.endsWith(".xml") ? segmento.slice(0, -4) : segmento;
  if (!SITEMAP_SEGMENTS.includes(nombre as SitemapSegment)) {
    return new Response("Not Found", { status: 404 });
  }
  // Sitio en `noindex` (panel o `HWE_NOINDEX`): urlset vacío y sin caché.
  if (await sitemapClosed()) {
    return xmlResponse(sitemapXml([]), { cacheable: false });
  }
  if (host.kind === "store") {
    // Una tienda solo publica sus segmentos, con sus datos (cabecera de ámbito).
    if (!scopedSitemapSegments().includes(nombre as SitemapSegment))
      return hostNotFound();
    return runWithScope(host.scope, async () =>
      xmlResponse(sitemapXml(await buildSitemapEntries(nombre as SitemapSegment))),
    );
  }
  return xmlResponse(sitemapXml(await buildSitemapEntries(nombre as SitemapSegment)));
}
