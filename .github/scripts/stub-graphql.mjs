// ============================================================================
//  Endpoint GraphQL de pega para el CI.
//
//  Responde `{"data":{}}` a cualquier petición. No imita el esquema: el objetivo
//  NO es construir con datos realistas, sino que el build se complete con el CMS
//  VACÍO y así ejercitar las ramas de fallback y null-handling de cada página.
//
//  Por qué hace falta: `next build` prerenderiza, y varias páginas ESTÁTICAS
//  bajo `[locale]` se renderizan SIEMPRE —no dependen de `generateStaticParams`,
//  que sí puede devolver lista vacía—, así que consultan GraphQL durante el
//  build. Un runner de GitHub no tiene WordPress, y `lib/catalog/products.ts`
//  propaga los errores de red A PROPÓSITO (convertirlos en 404 escondería una
//  caída del CMS detrás de "producto no encontrado"). Sin este stub el build
//  muere con ECONNREFUSED.
//
//  Esto es EXCLUSIVO del CI. El build de producción corre contra el WordPress
//  real; allí un fallo de red debe seguir rompiendo el build, porque ese build
//  sí hornea las páginas que se van a servir.
//
//  ── La ÚNICA excepción al "CMS vacío": la config pública ───────────────────
//  `/wp-json/hwe/v1/config` devuelve la paleta de `site-config.ci.json`. No es
//  un capricho: `fetchRemoteConfig` mezcla esa respuesta sobre `CONFIG_DEFAULTS`,
//  y con `{"data":{}}` el CI nunca ejercitaría la rama de ÉXITO de la config
//  remota (la que corre en producción), solo la de respaldo. El fixture
//  reproduce la paleta por defecto del framework; `tests/unit/ci-stub.test.ts`
//  comprueba que no diverge de `CONFIG_DEFAULTS`.
//
//  Solo `design.colors`: `typography` traería los enlaces a Google Fonts y con
//  ellos una dependencia de red dentro de cada spec.
//
//  GraphQL tampoco es siempre «vacío»: las operaciones de la landing de producto
//  (`ProductLandingsPublished`, `ProductBySlug` y `ProductLanding` del producto de prueba
//  `e2e-landing`, `ProductLandingLocales`, `RelatedLandingProducts` y `hweSlugFrom`) devuelven
//  un fixture para el e2e del módulo `product-landing`. Cualquier otra operación sigue vacía.
//
//  Tampoco es «vacío» `GET /wp-json/wc/v3/orders[/{10..13}]`, `customers/7`,
//  `hwe-banners/v1/banners/carousel` (un slide con imagen, que el propio stub sirve en
//  `/wp-content/uploads/e2e-banner.svg`), `hwe-shipping/v1/{methods,free-shipping/scope,rates}`
//  (un extra de envío, un alcance con una ciudad y una ciudad por distancia), las rutas internas
//  de geocodificación `hwe-shipping/v1/{geocode,reverse-geocode}` (candidatos fijos, sin llamar a
//  ningún proveedor), `hwe/v1/geo` (el paquete genérico de un país sin paquete, como el que sirve
//  WordPress para el `ES` por defecto) ni
//  `hwe/v1/coupons/public` (un cupón de prueba): los
//  pedidos y el cliente de prueba de los e2e de la cuenta (`STUB_ORDERS`).
//
//  Uso:  node .github/scripts/stub-graphql.mjs   (puerto: STUB_GRAPHQL_PORT, 8080)
//        STUB_SITE_CONFIG_EXTRA='{"payments":{"cash_enabled":true}}' añade secciones
// ============================================================================
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CONFIG_PATH = "/wp-json/hwe/v1/config";

/**
 * Solo un objeto plano; cualquier otra cosa se ignora al mezclar secciones.
 *
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function plainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : {};
}

/**
 * Config pública que sirve el stub: los colores del fixture, sus defaults
 * públicos de `memberships`, el estado de `modules` y, opcionalmente, las
 * secciones de `extra` (`STUB_SITE_CONFIG_EXTRA`, JSON). Sirve para que un e2e
 * ejercite algo desactivado por defecto —varios medios de pago, un módulo— sin
 * tocar el fixture. `extra` nunca sustituye la paleta y sus secciones se
 * mezclan con las del fixture en vez de reemplazarlas.
 *
 * Decisión del módulo `memberships`: el CI lo deja APAGADO (el fixture lo
 * declara así y `STUB_SITE_CONFIG_EXTRA` no lo enciende). No hay una pasada e2e
 * propia del módulo; su contrato con el módulo apagado se cubre en
 * `modules-off.spec.ts`. Si algún día se añade una pasada encendida, el stub
 * ya tiene el campo de catálogo (`hweMembership: null`) y puede añadirse el
 * fixture REST de niveles correspondiente.
 *
 * @param {any} fixture
 * @param {any} extra
 * @returns {Record<string, any>}
 */
export function buildSiteConfig(fixture, extra = {}) {
  const config = { ...extra, design: { colors: fixture.design.colors } };

  const memberships = {
    ...plainObject(fixture.memberships),
    ...plainObject(extra.memberships),
  };
  if (Object.keys(memberships).length > 0) config.memberships = memberships;

  const modules = { ...plainObject(fixture.modules), ...plainObject(extra.modules) };
  if (Object.keys(modules).length > 0) config.modules = modules;

  return config;
}

const line = (id, name, productId, quantity = 1) => ({
  id,
  name,
  product_id: productId,
  quantity,
  price: 25,
  total: String(25 * quantity),
  subtotal: String(25 * quantity),
});

const billing = {
  first_name: "Ana",
  last_name: "Ruiz",
  address_1: "Calle Mayor 1",
  city: "Madrid",
  postcode: "28001",
  country: "ES",
  email: "ana@example.com",
};

/**
 * Pedidos de prueba del cliente 7 (`GET /wp-json/wc/v3/orders/<id>`): uno por
 * estado que la vista de pedido distingue. Solo para los e2e de la cuenta.
 */
export const STUB_ORDERS = [
  // Completado y sin reseña → «Calificar pedido».
  { id: 10, status: "completed" },
  // Procesando → «Recibí mi pedido».
  { id: 11, status: "processing" },
  // Completado y ya calificado (espejo `_hwe_site_review`).
  {
    id: 12,
    status: "completed",
    meta_data: [
      {
        id: 1,
        key: "_hwe_site_review",
        value: {
          id: 5,
          rating: 4,
          content: "Muy buena compra.",
          date: "2026-10-01",
        },
      },
    ],
  },
  // En espera, pago en línea → «Pagar ahora».
  { id: 13, status: "on-hold", payment_method: "hwe_offline" },
].map((order) => ({
  number: String(order.id),
  currency: "EUR",
  total: "50.00",
  subtotal: "50.00",
  total_discount: "0.00",
  total_shipping: "0.00",
  total_tax: "0.00",
  customer_id: 7,
  date_created: "2026-09-30T10:00:00",
  date_modified: "2026-09-30T10:00:00",
  billing,
  shipping: billing,
  line_items: [line(order.id * 10 + 1, "Camiseta", 3, 2)],
  coupon_lines: [],
  payment_method: "cod",
  payment_method_title: "",
  meta_data: [],
  ...order,
}));

/** Cupón público de prueba (`hwe/v1/coupons/public`): 10 % en todo el catálogo. */
const STUB_COUPON = {
  code: "HOLA10",
  discountType: "percent",
  amount: 10,
  freeShipping: false,
  scope: "all",
  productSlugs: [],
  categorySlugs: [],
  excludedProductSlugs: [],
  excludedCategorySlugs: [],
  excludeSaleItems: false,
  minimumAmount: null,
  maximumAmount: null,
  requiresLogin: false,
  firstOrderOnly: false,
  perUserLimited: false,
  startsAt: null,
  endsAt: null,
};

const STUB_CUSTOMER = {
  id: 7,
  email: "ana@example.com",
  first_name: "Ana",
  last_name: "Ruiz",
  username: "ana",
  billing,
  shipping: billing,
  meta_data: [],
};

/** Paquete de país de reserva (`hwe/v1/geo`): texto libre, para el `ES` de la config por defecto. */
const STUB_GEO = {
  country: "generic",
  name: "Genérico",
  fallback: true,
  requested: "ES",
  dialCode: "",
  divisionLabel: "Provincia o estado",
  address: { division: "free", postcode: "optional", cityDivision: false },
  divisions: [],
  cities: [],
  documentTypes: [],
};

/** Extras de envío del módulo `shipping` (`hwe-shipping/v1/methods`). */
const STUB_SHIPPING_METHODS = [
  { id: 3, name: "Seguro de envío", added_value: 5 },
];

/** Alcance del envío gratis del módulo `shipping`: una ciudad, sin categorías ni productos. */
const STUB_FREE_SHIPPING_SCOPE = {
  categories: [],
  products: [],
  cities: ["Madrid"],
};

/** Ciudades del envío (`hwe-shipping/v1/rates`): solo nombre y tipo, nunca importes. */
const STUB_SHIPPING_RATES = [
  { name: "Madrid", type: "fixed" },
  { name: "Toledo", type: "distance" },
];

/**
 * Geocodificación interna del módulo (`hwe-shipping/v1/geocode`, `reverse-geocode`): candidatos
 * y dirección fijos, sin proveedor. El BFF valida la forma de la respuesta, así que el stub
 * devuelve lo mismo que WordPress: `{ results: [{ lat, lng, label }] }` y `{ label }`.
 */
const STUB_GEOCODE = {
  results: [{ lat: 40.4155, lng: -3.7074, label: "Plaza Mayor, Madrid" }],
};
const STUB_REVERSE_GEOCODE = { label: "Plaza Mayor, Madrid" };

/** Imagen del slide de prueba de los banners: un SVG sencillo servido por el propio stub. */
const BANNER_IMAGE_PATH = "/wp-content/uploads/e2e-banner.svg";
const BANNER_IMAGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="480"><rect width="1200" height="480" fill="#111111"/></svg>';

/** Carrusel de la portada (`hwe-banners/v1/banners/carousel`): un slide con imagen. */
const bannerCarousel = (origin) => ({
  intervalMs: 6000,
  slides: [
    {
      id: "1-0",
      bannerType: "carousel",
      location: "home",
      type: "default",
      image: `${origin}${BANNER_IMAGE_PATH}`,
      title: "Banner de prueba",
      subtitle: "Un slide servido por el stub",
    },
  ],
});

/** Producto de prueba con landing publicada (módulo `product-landing`). */
const LANDING_SLUG = "e2e-landing";
const LANDING_SLUG_EN = "e2e-landing-en";

const STUB_LANDING_PRODUCT = {
  id: "cHJvZHVjdDo5MDE=",
  databaseId: 901,
  name: "Producto con guía",
  slug: LANDING_SLUG,
  type: "SIMPLE",
  seoTitle: null,
  seoDescription: null,
  image: null,
  onSale: false,
  price: "25",
  regularPrice: "25",
  salePrice: null,
  stockStatus: "IN_STOCK",
  shortDescription: "Un producto de prueba",
  description: "<p>Descripción de prueba</p>",
  reviews: { averageRating: 0, edges: [] },
  related: { nodes: [] },
  // Campo del módulo `memberships`: público (sin requisito) en el fixture. Con
  // el módulo encendido la consulta del catálogo lo pide y así el stub sigue
  // siendo válido aunque el CI lo deje apagado por defecto.
  hweMembership: null,
  tr_en: {
    name: "Product with guide",
    shortDescription: "A test product",
    slug: LANDING_SLUG_EN,
  },
};

const STUB_LANDING = {
  published: true,
  seoTitle: "Guía de prueba",
  seoDescription: "Descripción SEO de la guía",
  seoOgImage: null,
  accent1: null,
  accent2: null,
  heroSubtitle: "Para empezar con calma",
  heroImage: null,
  sectionEduEnabled: true,
  eduKicker: "Educativa",
  eduTitle: "Cómo funciona",
  eduBody: "<p>Un cuerpo de <strong>prueba</strong>.</p>",
  eduImage: null,
  aboutTitle: "Sobre el producto de prueba",
  aboutBody: "<p>Cuerpo sobre el producto.</p>",
  sectionQualitiesEnabled: true,
  qualitiesTitle: null,
  sectionAdviceEnabled: true,
  adviceTitle: null,
  adviceIntro: null,
  ctaTitle: null,
  ctaText: null,
  sectionVideoEnabled: false,
  videoUrl: null,
  videoCaption: null,
  videoPoster: null,
  videoDate: null,
  closingTitle: "Para cerrar",
  closingText: "<p>Texto de cierre.</p>",
  closingCtaLabel: null,
  closingCtaHref: null,
  components: [
    { image: null, icon: "leaf", name: "Hoja de prueba", note: "Una nota", tr_en: { name: "Test leaf", note: "A note" } },
  ],
  qualities: [
    { icon: "sun", image: null, title: "Cualidad solar", text: "Da energía", tr_en: { title: "Solar quality", text: "Gives energy" } },
  ],
  adviceItems: [
    { heading: "¿Cómo se usa?", body: "Según la etiqueta.", tr_en: { heading: "How is it used?", body: "As labelled." } },
    { heading: null, body: "Guárdalo en un lugar fresco.", tr_en: { heading: null, body: "Keep it in a cool place." } },
  ],
  tr_en: {
    seoTitle: "Test guide",
    seoDescription: "SEO description of the guide",
    heroSubtitle: "To start calmly",
    eduKicker: "Educational",
    eduTitle: "How it works",
    eduBody: "<p>A <strong>test</strong> body.</p>",
    aboutTitle: "About the test product",
    aboutBody: "<p>About body.</p>",
    closingTitle: "To close",
    closingText: "<p>Closing text.</p>",
  },
};

/** Respuesta de WooGraphQL ante `product(id: $slug, idType: SLUG)` de un producto inexistente. */
const unknownProduct = (slug) => ({
  data: { product: null },
  errors: [{ message: `No product ID was found corresponding to the slug: ${slug}` }],
});

/**
 * Respuesta de GraphQL por operación para el e2e de la landing de producto, o
 * `undefined` si la operación no es una del fixture (entonces el stub contesta vacío).
 */
export function graphqlFixture(body) {
  const query = typeof body?.query === "string" ? body.query : "";
  const variables = body?.variables ?? {};
  const operation = query.match(/\b(?:query|mutation)\s+(\w+)/)?.[1];
  switch (operation) {
    case "ProductLandingsPublished":
      return { data: { hweProductLandingsPublished: [LANDING_SLUG] } };
    // WooGraphQL no responde `product: null` a un producto inexistente: lanza un
    // `UserError` (`errors[]`). El stub lo imita para que el e2e ejercite el mismo
    // camino que producción.
    case "ProductBySlug":
      return variables.slug === LANDING_SLUG
        ? { data: { product: STUB_LANDING_PRODUCT } }
        : unknownProduct(variables.slug);
    case "ProductLanding":
      return variables.slug === LANDING_SLUG
        ? { data: { product: { landing: STUB_LANDING } } }
        : unknownProduct(variables.slug);
    case "ProductLandingLocales":
      return {
        data: {
          products: {
            nodes: (variables.slugs ?? []).includes(LANDING_SLUG)
              ? [{ slug: LANDING_SLUG, landing: { tr_en: STUB_LANDING.tr_en, heroSubtitle: STUB_LANDING.heroSubtitle } }]
              : [],
          },
        },
      };
    case "RelatedLandingProducts":
      return { data: { products: { nodes: [] } } };
    case "SlugFrom":
      return {
        data: {
          hweSlugFrom:
            variables.postType === "product" && variables.slug === LANDING_SLUG_EN
              ? LANDING_SLUG
              : null,
        },
      };
    default:
      return undefined;
  }
}

/** Respuesta fija de la REST de WooCommerce, o `undefined` si no es una del fixture. */
function wooFixture(path) {
  const order = path.match(/^\/wp-json\/wc\/v3\/orders\/(\d+)$/);
  if (order) return STUB_ORDERS.find((o) => o.id === Number(order[1]));
  if (path === "/wp-json/wc/v3/orders") return STUB_ORDERS;
  if (path === "/wp-json/wc/v3/products/reviews") return [];
  if (path === "/wp-json/hwe/v1/coupons/public")
    return { items: [STUB_COUPON] };
  if (path === "/wp-json/hwe/v1/geo") return STUB_GEO;
  if (path === "/wp-json/hwe-shipping/v1/methods") return STUB_SHIPPING_METHODS;
  if (path === "/wp-json/hwe-shipping/v1/free-shipping/scope")
    return STUB_FREE_SHIPPING_SCOPE;
  if (path === "/wp-json/hwe-shipping/v1/rates") return STUB_SHIPPING_RATES;
  if (path === "/wp-json/hwe-shipping/v1/geocode") return STUB_GEOCODE;
  if (path === "/wp-json/hwe-shipping/v1/reverse-geocode")
    return STUB_REVERSE_GEOCODE;
  if (path === "/wp-json/wc/v3/customers/7") return STUB_CUSTOMER;
  return undefined;
}

/** Servidor HTTP del stub (sin escuchar: quien lo usa elige el puerto). */
export function createStubServer(siteConfig) {
  return createServer((req, res) => {
    // Se lee el cuerpo (las operaciones de GraphQL se distinguen por él) y, de
    // paso, se drena: sin consumirlo, el cliente puede quedarse esperando a que
    // se libere el socket.
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (path === BANNER_IMAGE_PATH) {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(BANNER_IMAGE_SVG);
        return;
      }
      const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
      let graphql;
      if (req.method === "POST" && path === "/graphql") {
        try {
          graphql = graphqlFixture(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          graphql = undefined;
        }
      }
      const body =
        path === CONFIG_PATH
          ? siteConfig
          : path === "/wp-json/hwe-banners/v1/banners/carousel"
            ? bannerCarousel(origin)
            : (graphql ?? wooFixture(path) ?? { data: {} });
      // Como WordPress (graphql-protection.php): una lectura con `errors` responde 500,
      // para que la Data Cache de Next no la guarde.
      const status =
        graphql && Array.isArray(graphql.errors) && graphql.errors.length > 0 ? 500 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const port = Number(process.env.STUB_GRAPHQL_PORT ?? 8080);
  const fixture = JSON.parse(
    readFileSync(new URL("./site-config.ci.json", import.meta.url), "utf8"),
  );
  const extra = process.env.STUB_SITE_CONFIG_EXTRA
    ? JSON.parse(process.env.STUB_SITE_CONFIG_EXTRA)
    : {};
  createStubServer(buildSiteConfig(fixture, extra)).listen(
    port,
    "127.0.0.1",
    () => {
      console.log(`stub GraphQL escuchando en http://127.0.0.1:${port}`);
    },
  );
}
