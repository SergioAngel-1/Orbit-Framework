import type { InstanceRegistry } from "@/lib/instance/types";

/**
 * Registro de la instancia de EJEMPLO (ver `examples/instance-minimal/README.md`).
 *
 * En el job «contrato» de CI este archivo se superpone al registro vacío del framework
 * para demostrar que una instancia puede declarar tags ISR propios (`/api/revalidate`
 * acepta `example` además de los tags del núcleo) y una landing con diseño propio.
 */
export const instanceRegistry: InstanceRegistry = {
  revalidationTags: ["example"],
  // Sin manifiesto de tarjetas sociales (lo escribe `scripts/generate-og-images.mjs` en el
  // registro del framework): se usa la tarjeta dinámica. El contrato espera el mapa vacío.
  ogCards: {},
  // Los campos NUEVOS del registro (contrato 2.2): una ruta de bajo impacto y la zona horaria.
  // El ejemplo superpuesto demuestra que el núcleo sabe leerlos sin que su suite dependa de ellos.
  publicPaths: {
    "/about": "/nosotros",
    // Una vista de auth: si un test del núcleo fija su URL interna sin aislar el
    // registro, el job «contrato» lo caza (ver `lib/auth/email-links.test.ts`).
    "/reset-password": "/example-access",
  },
  // Sitemap (contrato 2.3): una página propia y una exclusión neutras. El job «contrato»
  // superpone este registro y el sitemap/llms.txt del núcleo tienen que seguir generándose.
  sitemap: {
    pages: [{ path: "/example", changeFrequency: "yearly", priority: 0.3 }],
    exclude: ["/legal/cookies"],
    // Entradas dinámicas (contrato 2.10): el núcleo llama al proveedor al servir su segmento,
    // con la caché de datos y la etiqueta `example`. La carga es perezosa: el registro lo
    // importa también el proxy y el lector no debe entrar en su arranque.
    dynamic: [
      {
        id: "example",
        segment: "paginas",
        tags: ["example"],
        load: () => import("./lib/sitemap-entries").then((m) => m.exampleSitemapEntries()),
      },
    ],
  },
  // Redirecciones de legado (contrato 2.9): una ruta retirada responde 410 con `noindex` y la
  // página mínima de `goneResponse` (solo datos). El test estricto del proxy compila este
  // registro en el job «contrato».
  redirects: [{ from: "/example-retired/*", gone: true }],
  goneResponse: {
    title: "Esta página se retiró",
    message: "El contenido ya no está disponible.",
    links: [{ label: "Ir a la tienda", href: "/products" }],
  },
  // Plantillas de ruta por entidad (contrato 2.9). Comentadas a propósito: activas, la suite
  // del núcleo que corre el job «contrato» vería la ficha en `/shop/...` y no en
  // `/products/...`, y la instancia tendría que servir esas rutas con sus carpetas
  // (`app/[locale]/shop/[category]/[slug]` y `app/[locale]/shop/[slug]`).
  // entityPaths: { product: "/shop/{category}/{slug}", category: "/shop/{slug}" },
  timeZone: "America/Bogota",
  // Tiendas por host (contrato 2.8): la clase cerrada sirve menos páginas que la normal.
  // Solo actúa con `HWE_HOSTS`; sin el mapa, el núcleo no lo lee.
  hosts: {
    closed: {
      pages: [
        "/",
        "/access",
        "/login",
        "/register",
        "/products",
        "/cart",
        "/checkout",
      ],
    },
  },
  // Campos de producto declarativos: las mismas claves y tipos que `hwe_product_fields` del
  // backend (`mu-plugins/instance/50-example-product-field.php`).
  productFields: {
    example_usage: { type: "textarea", label: "Modo de uso" },
    example_weight: { type: "number", label: "Peso (g)" },
  },
  // Namespaces de mensajes de los Client Components propios: `components/example/` lee
  // `about`, que el núcleo no manda al navegador. Se suman a `CLIENT_NAMESPACES`; cada uno
  // debe existir en el catálogo de todos los idiomas (lo comprueba `client-messages.test.ts`).
  clientNamespaces: ["about"],
  landings: {
    // La ruta `/example` de este ejemplo es de UN solo tramo: una landing de raíz no puede
    // ocuparlo (el test de segmentos reservados lo exige).
    reservedRootSegments: ["example"],
    staticEntries: {
      // Debe coincidir con `hwe_landings_static_entries` del backend
      // (`mu-plugins/instance/40-example-landing.php`).
      "example-guide": {
        label: "Guía de ejemplo",
        base: "area",
        jsonLd: "article",
        // La sección única `example-callout` va tras la sección 1 (`s1`) y absorbe la FAQ.
        uniqueSections: [{ key: "example-callout", after: "s1" }],
        consumesBase: ["faq"],
      },
    },
  },
};
