// ============================================================================
//  Instrumentación de cliente (Sentry SDK v10).
//
//  Sentry 9+ sustituye `sentry.client.config.ts` por `instrumentation-client.ts`
//  (cargado automáticamente por Next.js en el navegador). Además exporta
//  `onRouterTransitionStart` para instrumentar las navegaciones del App Router.
//
//  Este archivo NO importa `@sentry/nextjs`: hacerlo metía el SDK (~70 kB gz
//  sin replay) en el bundle inicial de todas las páginas. El arranque vive en
//  `lib/observability/client-sentry.ts` y carga el SDK por import dinámico
//  cuando el navegador está inactivo (ver su cabecera).
//
//  El DSN: `NEXT_PUBLIC_SENTRY_DSN` si se horneó en el build; si no, el bloque de
//  datos del `<head>` (`<SentryRuntimeConfig />`, si el layout lo pinta); si no,
//  `GET /monitoring` en el camino diferido (núcleo: no depende del layout de la
//  instancia). Sin DSN, `createClientSentry` no pide el cargador: el chunk del
//  SDK existe en el build pero no se descarga.
// ============================================================================

import { createClientSentry } from "@/lib/observability/client-sentry";

const clientSentry = createClientSentry({
  loadSdk: () =>
    import("@/lib/observability/sentry-sdk-loader").then((loader) =>
      loader.loadSentrySdk(),
    ),
});

// Instrumentación de transiciones de ruta del App Router (Sentry v9+).
// Sin DSN es un no-op; con DSN adelanta la carga del SDK en la primera
// navegación si el navegador aún no había quedado inactivo.
export const onRouterTransitionStart = clientSentry.onRouterTransitionStart;
