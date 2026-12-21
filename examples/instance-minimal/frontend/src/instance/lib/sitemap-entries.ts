import type { InstanceSitemapDynamicEntry } from "@/lib/instance/types";

/**
 * Proveedor dinámico del sitemap del EJEMPLO (contrato 2.10). Una instancia real leería aquí su
 * catálogo del CMS (con `fetchGraphQL` o `wpFetch`); el ejemplo devuelve una entrada fija para
 * que el job «contrato» compruebe que el núcleo la publica sin depender de WordPress.
 */
export async function exampleSitemapEntries(): Promise<InstanceSitemapDynamicEntry[]> {
  return [{ path: "/example-dynamic", changeFrequency: "weekly", priority: 0.4 }];
}
