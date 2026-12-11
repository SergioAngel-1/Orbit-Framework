import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { getSession } from "@/lib/auth/session";
import { getAccessStatus } from "@/lib/access/server";
import { scopeSettings } from "@/lib/hosts/map";
import { closedPageMetadata, isClosedScope } from "@/lib/hosts/indexing";

// ============================================================================
//  Página de ACCESO de una tienda con registro aprobado (acceso por concesión,
//  docs/HOSTS.md) en el ejemplo vivo. La vista es de la instancia: aquí solo se
//  enseña el estado que da el núcleo (`lib/access/server.ts`). El formulario de
//  solicitud de una instancia real hace POST a `/api/access`.
//
//  Responde 200 (también en un host cerrado, con `noindex`): es la puerta de la
//  tienda. Es dinámica: depende de la sesión del cliente.
// ============================================================================

export const dynamic = "force-dynamic";

type Params = Promise<{ locale: string; scope: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { scope } = await params;
  return isClosedScope(scope) ? closedPageMetadata("Acceso") : { title: "Acceso" };
}

export default async function StoreAccess({ params }: { params: Params }) {
  const { locale, scope } = await params;
  setRequestLocale(locale);
  if (!scopeSettings(scope)) notFound();
  const session = await getSession();
  const status = await getAccessStatus(scope, Number(session?.userId ?? 0)).catch(() => null);

  return (
    <div className="max-w-xl">
      <h1 className="mb-4 text-2xl font-bold">Acceso a la tienda</h1>
      <p className="mb-2">
        Esta tienda requiere registro autorizado e inicio de sesión para ver sus productos.
      </p>
      {status === null ? (
        <p>No se pudo consultar el estado del acceso.</p>
      ) : !status.signed_in ? (
        <p>Inicia sesión o crea tu cuenta para solicitar el acceso.</p>
      ) : (
        <p>
          Estado de tu solicitud: <strong>{status.status}</strong>
          {status.reason ? ` (${status.reason})` : null}
        </p>
      )}
    </div>
  );
}
