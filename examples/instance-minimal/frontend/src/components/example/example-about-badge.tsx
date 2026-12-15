"use client";

import { useTranslations } from "next-intl";

// ============================================================================
//  Client Component PROPIO del ejemplo (`examples/instance-minimal`) que lee un
//  namespace que el núcleo no manda al navegador (`about`). Lo declara
//  `instanceRegistry.clientNamespaces`: sin esa línea, `client-messages.test.ts`
//  falla en el job «contrato» y en el navegador saldría la clave cruda.
//
//  Una instancia real leería SU namespace (añadido a su `messages/<idioma>.json`);
//  el ejemplo reutiliza uno del catálogo del starter porque no superpone catálogos.
// ============================================================================

export function ExampleAboutBadge() {
  const t = useTranslations("about");
  return (
    <span className="rounded-full bg-surface px-3 py-1 text-sm">
      {t("title")}
    </span>
  );
}
