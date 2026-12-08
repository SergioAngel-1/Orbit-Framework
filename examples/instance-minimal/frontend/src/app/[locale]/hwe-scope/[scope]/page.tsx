import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { scopeSettings } from "@/lib/hosts/map";
import { closedPageMetadata, isClosedScope } from "@/lib/hosts/indexing";

// ============================================================================
//  Portada de una TIENDA por host (`HWE_HOSTS`, docs/HOSTS.md) en el ejemplo vivo.
//
//  El proxy reescribe `https://<host de la tienda>/` a `/<idioma>/hwe-scope/<ámbito>`;
//  esta vista es de la instancia. Lee el ámbito de la ruta (no de una cabecera), da
//  404 si no está en el mapa y, en una tienda cerrada, metadatos `noindex` sin Open
//  Graph. Con ISR: el ámbito forma parte de la ruta y, por tanto, de la clave de caché.
// ============================================================================

export const revalidate = 300;

export function generateStaticParams(): { scope: string }[] {
  return [];
}

type Params = Promise<{ locale: string; scope: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { scope } = await params;
  return isClosedScope(scope) ? closedPageMetadata("Tienda") : { title: "Tienda" };
}

export default async function StoreHome({ params }: { params: Params }) {
  const { locale, scope } = await params;
  setRequestLocale(locale);
  const settings = scopeSettings(scope);
  if (!settings) notFound();

  return (
    <div className="max-w-3xl">
      <h1 className="mb-4 text-3xl font-extrabold tracking-tight">Tienda «{scope}»</h1>
      <p className="text-gray-600">
        Vista de la instancia para la tienda de este host ({settings.class}).
      </p>
    </div>
  );
}
