// ============================================================================
//  Mensajes que viajan al navegador.
//
//  `NextIntlClientProvider` serializa en el HTML de CADA página los mensajes que
//  se le pasan, y solo los Client Components los leen (`useTranslations`). Los
//  Server Components resuelven los suyos en el servidor con `getTranslations`, sin
//  pasar por el proveedor. Mandar el catálogo entero metía en cada página, p. ej.,
//  los textos legales completos, que ningún componente de cliente usa.
//
//  Esta lista es el contrato: los namespaces que algún Client Component lee.
//  `client-messages.test.ts` recorre el código y falla si un Client Component usa
//  un namespace que no esté aquí (el síntoma de olvidarlo sería un texto con la
//  clave cruda, solo en el navegador).
//
//  Una instancia con Client Components propios que leen SUS namespaces los declara
//  en `instanceRegistry.clientNamespaces` (solo datos): se suman a esta lista. Sin
//  el campo, el resultado es exactamente el de esta lista.
// ============================================================================

import { instanceRegistry } from "@/instance/registry";
import type { InstanceRegistry } from "@/lib/instance/types";

export const CLIENT_NAMESPACES = [
  "account",
  "addToCart",
  "addresses",
  "blog",
  "cart",
  "changePassword",
  "checkout",
  "common",
  "consent",
  "forgotPassword",
  "form",
  "login",
  "nav",
  "products",
  "register",
  "resetPassword",
  "site",
  "twoFactor",
  "verifyEmail",
  "wishlist",
] as const;

/**
 * Namespaces que viajan al navegador: los del núcleo y, detrás, los que declara la
 * instancia (`clientNamespaces`), sin duplicados y en ese orden.
 */
export function clientNamespaces(
  registry: Pick<InstanceRegistry, "clientNamespaces"> = instanceRegistry,
): readonly string[] {
  return [
    ...new Set<string>([...CLIENT_NAMESPACES, ...(registry.clientNamespaces ?? [])]),
  ];
}

/** Solo los namespaces que usa algún Client Component (núcleo + instancia). */
export function pickClientMessages(
  messages: Record<string, unknown>,
  namespaces: readonly string[] = clientNamespaces(),
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const namespace of namespaces) {
    if (namespace in messages) picked[namespace] = messages[namespace];
  }
  return picked;
}
