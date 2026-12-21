import "server-only";
import { getSiteConfig } from "@/lib/config";
import type { InstanceSitemapDynamicEntry } from "@/lib/instance/types";

/**
 * Proveedor dinámico del sitemap del EJEMPLO (contrato 2.10). Como el de una instancia real,
 * lee WordPress con código `server-only` del núcleo (la config del sitio, `lib/config` →
 * `wpFetch`): el job «contrato» construye el frontend con este ejemplo superpuesto, así que
 * `next build` demuestra que un proveedor así no entra en el bundle del cliente. Devuelve una
 * entrada fija para no depender de lo que tenga el stub de GraphQL: si la config no llega,
 * `getSiteConfig` cae a los valores por defecto y la entrada sale igual.
 */
export async function exampleSitemapEntries(): Promise<InstanceSitemapDynamicEntry[]> {
  const config = await getSiteConfig();
  const changeFrequency = config ? "weekly" : "monthly";
  return [{ path: "/example-dynamic", changeFrequency, priority: 0.4 }];
}
