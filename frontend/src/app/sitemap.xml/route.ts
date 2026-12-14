import { getSiteConfig, isFallbackSiteConfig } from "@/lib/config";
import { SITEMAP_SEGMENTS } from "@/lib/seo/sitemap-segments";
import { sitemapIndexXml, xmlResponse } from "@/app/_sitemap/xml";
import { logger } from "@/lib/observability/logger";
import { dotRouteHost, hostNotFound } from "@/lib/hosts/dot-routes";
import { scopeOrigin } from "@/lib/hosts/base-url";
import { scopedSitemapSegments, sitemapClosed } from "@/app/_sitemap/entries";

// ============================================================================
//  /sitemap.xml — ÍNDICE de los sitemaps segmentados.
//
//  Es la URL que anuncia `robots.txt` y la que se da de alta en Search
//  Console; los ficheros reales viven en `/sitemap/<segmento>.xml`.
// ============================================================================

export const runtime = "nodejs";
// Dinámico a propósito: un ISR se prerenderiza en el build de la imagen, que corre SIN
// WordPress, y servía el resultado degradado (vacío / 404) hasta una hora tras cada
// despliegue. Los datos van por la Data Cache con sus tags y el CDN cachea la respuesta
// (`s-maxage`), así que pedirlo en cada petición es barato.
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  // Tiendas por host: un host cerrado, desconocido o una tienda sin sitemap → 404.
  const host = dotRouteHost(request);
  if (host.kind === "unknown") return hostNotFound();
  if (
    host.kind === "store" &&
    (host.settings.class === "closed" || !host.settings.sitemap)
  ) {
    return hostNotFound();
  }

  const config = await getSiteConfig();

  // Mismo criterio que los segmentos y que robots.txt: con la config
  // degradada, `brand.url` es el default de código y el índice mandaría al
  // crawler a un dominio que no es el nuestro. Un índice vacío es válido.
  if (isFallbackSiteConfig(config)) {
    logger.error(
      { event: "sitemap_index.degraded_config" },
      "sitemap index: config del sitio degradada; se emite vacío",
    );
    return xmlResponse(sitemapIndexXml([]), { cacheable: false });
  }

  // Sitio en `noindex` (panel o `HWE_NOINDEX`): índice vacío y sin caché, para que al
  // volver a indexar el CDN no siga sirviendo el vacío.
  if (await sitemapClosed()) {
    return xmlResponse(sitemapIndexXml([]), { cacheable: false });
  }

  if (host.kind === "store") {
    const origin = scopeOrigin(host.scope);
    if (!origin) return hostNotFound();
    return xmlResponse(
      sitemapIndexXml(scopedSitemapSegments().map((s) => `${origin}/sitemap/${s}.xml`)),
    );
  }

  const base = config.brand.url.replace(/\/$/, "");
  return xmlResponse(
    sitemapIndexXml(SITEMAP_SEGMENTS.map((s) => `${base}/sitemap/${s}.xml`)),
  );
}
