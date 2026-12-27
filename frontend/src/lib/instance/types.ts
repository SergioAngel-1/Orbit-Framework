/**
 * Contrato de datos núcleo ↔ instancia (frontend).
 *
 * `InstanceRegistry` describe TODO lo que el núcleo puede leer de la instancia:
 * solo datos, nunca componentes de React. La instancia lo rellena en
 * `src/instance/registry.ts`, que es el ÚNICO módulo de instancia que el núcleo
 * importa (ver la regla ESLint «Frontera núcleo/instancia»).
 *
 * Campos que existirán (cada uno lo añade su tarea):
 * - `revalidationTags` (esta tarea): tags ISR extra para `/api/revalidate`.
 * - `decorPresets` (módulo `banners`): visuales decorativos de plantilla.
 * - `landings` (módulo `landings`): landings con diseño propio y sus secciones únicas.
 * - `productFields` (mu-plugin `hwe-product-fields`): declaración de los campos de producto.
 * - `clientNamespaces`: namespaces de mensajes que leen los Client Components de la instancia.
 */

import type { ColorScheme } from "@/lib/config/types";

/** Política de inversión de un visual decorativo en tema oscuro (ver `lib/banners/decor-presets`). */
export type DecorInvert = "theme" | "light" | "never";

/** Un visual decorativo de plantilla de un slide de banner. */
export interface DecorPreset {
  /** Ruta pública del archivo (SVG) en `frontend/public`. */
  src: string;
  /** Por defecto, `theme`. */
  invert?: DecorInvert;
}

/**
 * Una sección ÚNICA de una landing con diseño propio: una pieza de código de la instancia que se
 * inserta tras una sección base. Solo datos: el mapa `clave → componente` vive en las vistas de la
 * instancia (el núcleo nunca importa componentes).
 */
export interface UniqueSectionDeclaration {
  /** Clave de la sección; la vista de la instancia la mapea a un componente. */
  key: string;
  /**
   * Slot base tras el que se inserta (`hero`, `lead`, `s1`…`s5`, `quote`, `faq`, `products`,
   * `closing`). Un ancla CONSUMIDA (ver `consumesBase`) no existe en el flujo: la sección se
   * empuja al final. Entre varias con la misma ancla manda el orden de declaración.
   */
  after: string;
}

/**
 * Una landing con diseño propio (secciones de código). Debe declararse también en el backend con
 * el filtro `hwe_landings_static_entries` (misma clave, `base` y tipo): así su contenido se edita
 * en el mismo panel. Un identificador del panel que choque con una estática se ignora.
 */
export interface InstanceLandingEntry {
  /** Nombre legible (respaldo del título del hero). */
  label: string;
  /** Último tramo de la URL por defecto. Sin él, el propio identificador. */
  path?: string;
  /** Tramo por defecto en un idioma concreto (`{ en: "usage-guide" }`). */
  paths?: Record<string, string>;
  /** Dónde cuelga por defecto: `area` (`/learn/<tramo>`) o `root` (`/<tramo>`). */
  base?: "area" | "root";
  /** Tipo de datos estructurados. Por defecto `article`. */
  jsonLd?: "article" | "person";
  /** Secciones únicas por código, en orden de declaración. */
  uniqueSections?: UniqueSectionDeclaration[];
  /**
   * Secciones base que una sección única absorbe: salen del RENDER, no del DATO. Se filtran
   * ANTES de resolver las anclas `after`.
   */
  consumesBase?: string[];
  /** Si la FAQ se pinta junto a esta sección (`s1`…`s5`) en vez de como banda propia. */
  faqAside?: string;
  /** Claves i18n (de la instancia) del SEO por defecto cuando el CMS no lo trae. */
  seoFallback?: { titleKey: string; descriptionKey: string } | null;
  /** Pistas de presentación opacas para las vistas de la instancia (el núcleo no las lee). */
  hints?: Record<string, string>;
}

export interface InstanceLandings {
  /** Landings con diseño propio, por identificador. */
  staticEntries: Record<string, InstanceLandingEntry>;
  /** Tramos de la raíz que la instancia ocupa con rutas propias (además de los del núcleo). */
  reservedRootSegments?: string[];
  /** Orden editorial de los grupos del índice de landings de producto (slugs de categoría). */
  productGroupOrder?: string[];
}

/** Tipos de campo de producto declarativo (`hwe_product_fields`). */
export type ProductFieldType =
  | "text"
  | "textarea"
  | "richtext"
  | "url"
  | "number"
  | "boolean"
  | "select"
  | "color"
  | "image";

/** Cómo el frontend conoce un campo de producto declarado en el backend. */
export interface ProductFieldDeclaration {
  /** Debe coincidir con el `type` del filtro `hwe_product_fields`. */
  type: ProductFieldType;
  /** Etiqueta para pintarlo (la ficha del starter lista los campos con valor). */
  label?: string;
}

/**
 * Valores de los campos de producto, por clave. Vacía en el núcleo (que no declara campos): la
 * instancia la amplía por *module augmentation* para tipar `product.fields`:
 *
 *     declare module "@/lib/instance/types" {
 *       interface ProductFieldValues { dosage?: string; weight?: string }
 *     }
 *
 * Lo que no llega es `undefined`: un campo sin valor no viaja.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ProductFieldValues {}

/**
 * Valor de una ruta pública: el mismo tramo para todos los idiomas (`"/productos"`) o uno por
 * idioma (`{ es: "/productos", en: "/products" }`). Un idioma sin entrada conserva el tramo
 * interno en ese idioma.
 */
export type PublicPathValue = string | Readonly<Record<string, string>>;

/** Mapa ruta interna → ruta pública (`"/products": "/productos"`). */
export type PublicPathMap = Readonly<Record<string, PublicPathValue>>;

/** Frecuencia de cambio que admite el protocolo de sitemaps. */
export type SitemapChangeFrequency =
  "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";

/** Una página propia de la instancia que se anuncia en el sitemap. */
export interface InstanceSitemapPage {
  /** Ruta INTERNA (formato de `pathnames`, p. ej. `"/example-page"`). */
  path: string;
  /** Por defecto, `"monthly"`. */
  changeFrequency?: SitemapChangeFrequency;
  /** Entre 0 y 1. Por defecto, `0.5`. */
  priority?: number;
}

/**
 * Una entrada que la instancia calcula al pedirse el sitemap (`InstanceSitemapProvider`): una
 * página propia que además puede existir solo en algunos idiomas, cambiar de tramo con el
 * idioma y llevar su fecha real de modificación.
 */
export interface InstanceSitemapDynamicEntry extends InstanceSitemapPage {
  /** Idiomas en que existe (por defecto, todos). Siempre incluye el idioma por defecto. */
  locales?: readonly string[];
  /** Ruta INTERNA por idioma cuando el tramo cambia con el idioma; uno sin entrada usa `path`. */
  paths?: Readonly<Record<string, string>>;
  /** Fecha ISO de la última modificación REAL; sin ella no se emite `lastmod`. */
  lastModified?: string;
}

/** Segmentos del sitemap en los que una instancia puede publicar entradas dinámicas. */
export type InstanceSitemapSegment = "paginas" | "catalogo" | "blog";

/**
 * Proveedor de entradas dinámicas del sitemap (contrato 2.10): fichas que salen del CMS y
 * cambian sin redesplegar. El núcleo lo llama al servir su segmento, guarda el resultado en la
 * caché de datos de Next con `tags` y `revalidate` (una revalidación de esas etiquetas lo
 * refresca) y, si falla o tarda, omite sus entradas con un evento en el log: el sitemap nunca
 * se cae por él. Ver `lib/instance/sitemap-dynamic.ts`.
 *
 * Se declara en el registro de SERVIDOR (`InstanceServerRegistry`, en
 * `src/instance/registry.server.ts`), nunca en `InstanceRegistry`: `load` lee el CMS con código
 * `server-only`, y el registro normal acaba en el bundle del cliente.
 */
export interface InstanceSitemapProvider {
  /** Nombre estable (clave de la caché y de los logs): `[a-z0-9-]`, único. */
  id: string;
  /** Segmento donde se publican. Por defecto, `"catalogo"`. */
  segment?: InstanceSitemapSegment;
  /**
   * Etiquetas ISR que invalidan sus datos: las del núcleo (`products`, `posts`…) o las de
   * `revalidationTags`. Al menos una.
   */
  tags: readonly string[];
  /** Segundos de vida en la caché de datos. Por defecto, 300. */
  revalidate?: number;
  /** Las entradas, con rutas INTERNAS (`publicPaths` sigue mandando en la URL). */
  load: () => Promise<readonly InstanceSitemapDynamicEntry[]>;
}

/**
 * Ajustes del sitemap y de `llms.txt` declarados por la instancia: páginas propias y rutas
 * que no se anuncian; ver `lib/instance/sitemap.ts`. Solo datos: las entradas calculadas al
 * pedirse van en `InstanceServerRegistry.sitemap.dynamic`.
 */
export interface InstanceSitemap {
  /** Páginas propias, en el segmento `paginas`, expandidas a todos los idiomas. */
  pages?: readonly InstanceSitemapPage[];
  /**
   * Rutas INTERNAS que no se anuncian: exactas (`"/legal/privacy"`) o un prefijo con `/*`
   * (`"/products/*"`, que incluye las fichas y sus landings).
   */
  exclude?: readonly string[];
}

/**
 * Registro de SERVIDOR de la instancia (contrato 2.10): lo que solo puede ejecutarse en el
 * servidor. Lo exporta `src/instance/registry.server.ts` como `instanceServerRegistry`, un
 * módulo con `import "server-only"` que solo importan módulos de servidor del núcleo
 * (`lib/instance/sitemap-dynamic.ts`); la regla «Registro de servidor» de ESLint lo impone.
 *
 * Existe porque `InstanceRegistry` (`registry.ts`) está en el grafo del CLIENTE (lo leen el
 * routing, el `Link` traducido o los mensajes del cliente) y el bundler sigue hasta los
 * `import()` perezosos: un lector del CMS declarado allí rompe `next build`.
 */
export interface InstanceServerRegistry {
  sitemap?: {
    /**
     * Proveedores de entradas dinámicas del sitemap. Como `InstanceSitemap.pages`, ganan a
     * `exclude` y no se duplican con una ruta ya anunciada. No entran en `llms.txt`. Sin el
     * campo, nada cambia.
     */
    dynamic?: readonly InstanceSitemapProvider[];
  };
  /**
   * De dónde llegó quien compra, para el módulo `abandoned-carts` (contrato 2.11). Lo llama el
   * núcleo en cada mutación del carrito, solo con el módulo encendido, con las cabeceras de la
   * petición del navegador (la cookie de atribución de la instancia va en `cookie`).
   *
   * `null` = sin origen. Devuélvelo también sin consentimiento de medición: el núcleo no lo
   * comprueba. No hagas peticiones aquí: retrasarían cada cambio del carrito. Si lanza, el carrito
   * sigue y se registra `instance.cart_source_failed`.
   */
  cartSource?: (headers: Headers) => CartSource | null | Promise<CartSource | null>;
}

/** Origen de un carrito. Una parte ausente, de más de 100 caracteres o con «@» no se guarda. */
export interface CartSource {
  /** P. ej. `utm`, `organic`, `referral`. */
  type?: string;
  source?: string;
  medium?: string;
  campaign?: string;
}

/**
 * Redirección de la instancia (ver `lib/instance/redirects.ts`). `from` es la ruta PÚBLICA
 * tal como llega, exacta o un prefijo con `/*`; `to`, una ruta del sitio o una URL http(s)
 * (con `*` para copiar el resto de un prefijo). 301 salvo `permanent: false` (302).
 *
 * Con `gone: true` (y sin `to`) la ruta ya no existe ni tiene sustituta: el proxy responde
 * **410** con `X-Robots-Tag: noindex` y la página mínima de `InstanceRegistry.goneResponse`.
 */
export type InstanceRedirect =
  | { from: string; to: string; permanent?: boolean; gone?: false }
  | { from: string; gone: true; to?: never; permanent?: never };

/** Un enlace de salida de la página 410. */
export interface GoneResponseLink {
  label: string;
  /** Ruta del sitio (`/`, `/products`) o URL http(s). */
  href: string;
}

/**
 * Página mínima de una ruta retirada (410). Solo datos: el proxy la compone en un HTML
 * autocontenido, sin hojas de estilo ni componentes. Sin el campo, textos neutros en español.
 */
export interface GoneResponse {
  /** Título (`<title>` y encabezado). */
  title?: string;
  /** Párrafo bajo el título. */
  message?: string;
  /** Enlaces de salida. Por defecto, uno a la home. */
  links?: readonly GoneResponseLink[];
  /** Colores CSS (`#fff`, `rgb(…)`, un nombre). Uno inválido se ignora. */
  colors?: { background?: string; foreground?: string; link?: string };
  /** Idioma del documento (`lang`). Por defecto, `es`. */
  lang?: string;
}

/**
 * Plantillas de la ruta PÚBLICA de cada entidad del catálogo (ver
 * `lib/instance/entity-paths.ts`), sin prefijo de idioma. Marcadores: `{slug}` (obligatorio)
 * y, solo en `product`, `{category}` (la categoría hoja del producto).
 * P. ej. `{ product: "/shop/{category}/{slug}", category: "/shop/{slug}" }`.
 */
export interface EntityPathTemplates {
  product?: string;
  category?: string;
}

/** Rutas que sirve un host de tienda de una clase (`lib/hosts/routes.ts`). */
export interface InstanceHostRoutes {
  /** Páginas (ruta INTERNA sin idioma; `/` es exacta, el resto casa por tramo). */
  pages?: readonly string[];
  /** Rutas del BFF (`/api/...`; con barra final casa por prefijo). */
  api?: readonly string[];
}

export interface InstanceRegistry {
  /** Tags ISR extra que `/api/revalidate` acepta además de los del núcleo. */
  revalidationTags: string[];
  /**
   * Listas blancas de rutas de los hosts de tienda, por clase (`store`, `closed`). Solo
   * actúan con el mapa de hosts encendido (`HWE_HOSTS`); sin el campo, las del núcleo
   * (`DEFAULT_STORE_PAGES`, `DEFAULT_STORE_API`).
   */
  hosts?: { store?: InstanceHostRoutes; closed?: InstanceHostRoutes };
  /**
   * Rutas públicas de la instancia: ruta **interna** (el formato de `pathnames` de next-intl,
   * p. ej. `"/products"` o `"/products/[slug]"`) → tramo **público** con el que se sirve, igual
   * para todos los idiomas (`"/products": "/productos"`) o por idioma
   * (`"/products": { es: "/productos", en: "/products" }`).
   *
   * Un hijo sin entrada propia hereda el prefijo de su padre: declarar `"/account": "/cuenta"`
   * mueve `/account/orders` a `/cuenta/orders`; una entrada propia manda. Las carpetas de
   * `app/[locale]/` NO cambian: el núcleo traduce, redirige la ruta interna (308) y reescribe la
   * pública a la interna. Sin este campo, todas las URL son las de siempre.
   */
  publicPaths?: PublicPathMap;
  /**
   * Sitemap de la instancia: páginas propias que se añaden al segmento `paginas` y rutas que
   * no se anuncian (ni en el sitemap ni en `llms.txt`). Sin el campo, nada cambia.
   */
  sitemap?: InstanceSitemap;
  /**
   * Redirecciones 301 de la migración (URLs de la web anterior → las nuevas). Las aplica el
   * proxy antes que el idioma; ver `lib/instance/redirects.ts`. Sin el campo, ninguna.
   */
  redirects?: readonly InstanceRedirect[];
  /**
   * Página de las rutas retiradas (`redirects` con `gone: true`, 410): título, mensaje,
   * enlaces de salida y colores. Sin el campo, la neutra del núcleo.
   */
  goneResponse?: GoneResponse;
  /**
   * Rutas públicas de la ficha de producto y de la categoría con marcadores
   * (`"/shop/{category}/{slug}"`, `"/shop/{slug}"`). Todos los consumidores del núcleo
   * (enlaces, sitemap, `llms.txt`, IndexNow, enlaces del blog y de los banners) emiten esa
   * ruta; la instancia la sirve con sus carpetas de `app/[locale]/` (el proxy no reescribe).
   * Para esa entidad la plantilla manda sobre `publicPaths`. Sin el campo, `/products/<slug>`
   * y `/categories/<slug>` de siempre.
   */
  entityPaths?: EntityPathTemplates;
  /**
   * Días que dura la cookie de referido `hwe_ref`, entero de 1 a 365. Sin el campo, 30. Va aquí y
   * no en el Control Center porque la escribe el proxy, que no consulta la config.
   */
  referralCookieDays?: number;
  /**
   * Esquema de color cuando WordPress no responde y no se puede leer `design.color_scheme`. Sin el
   * campo, `system`. Una instancia sin tema oscuro declara `light`: un fallo de la API no debe
   * cambiar el aspecto de la tienda.
   */
  colorSchemeFallback?: ColorScheme;
  /**
   * Zona horaria de la tienda (IANA, p. ej. `"America/Bogota"`), igual para todos los idiomas
   * o por idioma (`{ es: "America/Bogota", en: "America/New_York" }`). La usa
   * `i18n/request.ts` para formatear fechas y horas. Sin ella, se mantienen los valores de
   * siempre (`es` → `Europe/Madrid`, `en` → `America/New_York`).
   */
  timeZone?: string | Record<string, string>;
  /**
   * Manifiesto de las tarjetas sociales estáticas de la instancia
   * (`"<vista>.<idioma>" → hash`), que escribe `npm run og:generate`. Vacío =
   * todas las vistas usan la tarjeta dinámica de marca.
   */
  ogCards?: Record<string, string>;
  /**
   * Visuales decorativos de plantilla de los slides de banner: clave → archivo. El orden
   * importa (el primero es el respaldo) y las claves deben coincidir con las del filtro
   * PHP `hwe_banners_decor_presets`.
   */
  decorPresets?: Record<string, DecorPreset>;
  /** Landings con diseño propio y datos del motor de landings (módulo `landings`). */
  landings?: InstanceLandings;
  /**
   * Campos de producto declarativos (`hwe_product_fields` en el backend): clave → tipo y
   * etiqueta. Con ella el frontend sabe qué campos existen y cómo tratarlos; los valores salen
   * de `Product.hweFields(locale)` y se tipan con `ProductFieldValues`.
   */
  productFields?: Record<string, ProductFieldDeclaration>;
  /**
   * Namespaces de mensajes (claves raíz del catálogo) que leen los Client Components PROPIOS
   * de la instancia (`useTranslations("miNamespace")`). Se suman a `CLIENT_NAMESPACES`
   * (`lib/i18n/client-messages.ts`): el layout los manda al navegador y el test que recorre
   * los Client Components los acepta. Cada uno debe existir en el catálogo de todos los
   * idiomas (un test lo comprueba). Sin el campo, viajan solo los del núcleo.
   */
  clientNamespaces?: readonly string[];
}
