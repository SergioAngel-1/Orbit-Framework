import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { scopeSettings } from "@/lib/hosts/map";
import { closedPageMetadata, isClosedScope } from "@/lib/hosts/indexing";
import "../../../globals.css";

// ============================================================================
//  Layout RAÍZ de las tiendas por host (docs/HOSTS.md) en el ejemplo vivo.
//
//  El árbol `app/hwe-scope/[locale]/[scope]/` es hermano de `app/[locale]/`: no
//  hereda su cabecera, su menú, su analítica ni su JSON-LD (que llevan la marca y la
//  URL del sitio principal). Este layout conoce el ámbito y su clase por parámetros:
//  en una tienda cerrada, metadatos noindex sin Open Graph y ninguna medición. Una
//  instancia real pone aquí su propia cabecera de tienda.
// ============================================================================

type Params = Promise<{ locale: string; scope: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { scope } = await params;
  return isClosedScope(scope) ? closedPageMetadata() : {};
}

export default async function StoreRootLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Params;
}) {
  const { locale, scope } = await params;
  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) notFound();
  const settings = scopeSettings(scope);
  if (!settings) notFound();
  setRequestLocale(locale);

  return (
    <html lang={locale}>
      <body className="min-h-screen antialiased" data-store-class={settings.class}>
        {/* La instancia monta aquí su proveedor de analítica solo si
            `measurementAllowed(scope)` (nunca en una tienda cerrada). */}
        <main className="mx-auto max-w-5xl p-4">{children}</main>
      </body>
    </html>
  );
}
