# Tiendas por host

Un mismo despliegue puede servir **varias tiendas, cada una en su host** (`norte.tienda.com`,
`sur.tienda.com`…), con el catálogo, el checkout, la cuenta y los correos del framework. Está
**apagado por defecto**: sin `HWE_HOSTS`, el framework se comporta exactamente igual que siempre.

Contrato de instancia **2.8.0** (`docs/UPGRADE.md` §3.16).

## 1. Conceptos

| Término | Qué es |
|---|---|
| **Ámbito** | Identificador de una tienda (`[a-z][a-z0-9-]{0,39}`). El ámbito **principal** es el sitio de siempre (sin id). |
| **Clase** | `store` (tienda normal) o `closed` (tienda aislada: sin indexación, sin medición, sesión propia, sin la marca del principal). |
| **Mapa** | `HWE_HOSTS`: qué hosts son del principal y cuáles de cada tienda. Se lee en ejecución. |
| **Árbol de la tienda** | `app/hwe-scope/[locale]/[scope]/…`: las vistas de las tiendas. Son de la **instancia**; el núcleo reescribe hacia él. |

## 2. El mapa (`HWE_HOSTS`)

```json
{
  "main": ["tienda.com"],
  "scopes": {
    "norte": { "hosts": ["norte.tienda.com"], "class": "store", "sitemap": true },
    "sur":   { "hosts": ["sur.tienda.com"],   "class": "closed", "access": true }
  }
}
```

Por ámbito: `sitemap` y `llms` (por defecto `false`: 404), `measurement` (por defecto `true`;
siempre `false` en `closed`) y `access` (catálogo con acceso por concesión, entrega B). Un mapa mal
formado aborta el arranque en producción (`secret-guard`) y, si llegara a cargarse, el proxy
responde 404 a todo (falla cerrado).

## 3. Qué hace el núcleo con el mapa encendido

- **Proxy:** un host fuera del mapa → 404. Un host de tienda solo sirve su lista blanca de páginas
  (`InstanceRegistry.hosts.<clase>.pages`; por defecto `DEFAULT_STORE_PAGES`) y de rutas del BFF
  (`…api`; por defecto `DEFAULT_STORE_API`), y sus páginas se reescriben a
  `/hwe-scope/<idioma>/<ámbito>/…`. Ese árbol responde 404 si se pide por su URL, con o sin mapa.
  Las rutas firmadas (webhooks, revalidación) y `/api/health` no dependen del host.
- **Ámbito de la petición:** sale **siempre del `Host`** (`withHostScope` en los Route Handlers,
  `runWithScope` en las páginas de la tienda). Nunca de una cabecera de la petición: las rutas con
  punto (`/api/x/12.0`) no pasan por el proxy. Hacia WordPress, el BFF manda `X-HWE-Scope`, que
  `hwe-scope.php` solo cree con el secreto interno.
- **Rutas con punto:** `robots.txt` de un host cerrado = `User-agent: *` y `Disallow: /`, sin
  ningún `Allow` (también con `HWE_NOINDEX`). Sitemap, `llms.txt`, `indexnow.txt` y
  `security.txt` por host. IndexNow solo anuncia productos que WordPress marca como anunciables
  (`hwe_product_announceable`).
- **Cookies:** solo las de sesión pueden compartirse con `COOKIE_DOMAIN` (sesión compartida,
  apagada sin la variable), y entonces se llaman `<base>_sh`; el resto son siempre del host. En un
  host cerrado ninguna lleva dominio y todas se llaman `__Host-…`. Cada modo tiene su nombre: dos
  variantes nunca conviven con el mismo. El origen permitido de una escritura es el del propio host.
- **Lecturas de pedidos y clientes sin petición de un host** (`runUnscoped`): con el mapa
  encendido, toda lectura de `/orders` o `/customers` por `wc/v3` se aísla en el ámbito del `Host`,
  y fuera de una petición, en el principal. Una ruta **de servidor a servidor** de la instancia
  que deba ver los pedidos de todas las tiendas (un webhook de pago, una conciliación, una
  exportación) envuelve su trabajo en `runUnscoped(fn)` (`@/lib/hosts/scope-context`), como el
  webhook de pago del núcleo. Solo en rutas autenticadas por firma o secreto, nunca en una que
  responda a un cliente: le enseñaría pedidos de otras tiendas.
- **Datos de compra:** pedidos (marcados con `_hwe_scope`), carrito (un `Cart-Token` propio del
  host, sin carrito persistente de Woo en las tiendas), favoritos, libreta y dirección de la
  cuenta, por tienda (`hwe-scope-data.php`).
- **Medición:** `measurementAllowed(ámbito)`. Sin medición, ni CAPI, ni contexto de seguimiento
  en el pedido, ni aviso externo, ni Sentry; el host cerrado lleva una CSP sin analítica.
- **Carritos (`abandoned-carts`):** cada carrito guarda su tienda y el panel las separa; una tienda sin
  medición no se registra. Comprar en una tienda no marca como duplicado un pedido sin pagar de otra.
- **Correos:** el de un pedido de una tienda usa los filtros `hwe_email_*` de la instancia.
- **Programas:** ranuras «solo quitan» (`hwe_memberships_discount_applies`,
  `hwe_memberships_free_delivery_allowed`, `hwe_loyalty_event_earns`,
  `hwe_loyalty_product_bonus_allowed`).

### Acceso por concesión (`hwe-access.php`)

- **Requisito** `session` o `grant` (concesión aprobada) por tienda (Usuarios → Accesos,
  `hwe_access_scopes`), por producto o por categoría (meta `_hwe_access`); gana el más exigente.
  Un rango de membresía no da la concesión ni la concesión da un rango; si el catálogo exclusivo
  de `memberships` también restringe un producto, hacen falta los dos.
- **Oculto:** lo que el cliente no puede ver no existe para él en listados, lecturas sueltas,
  GraphQL, búsqueda, reseñas y comentarios (también `wp/v2/comments?type=review`, partidos por el
  ámbito del producto en la consulta), medios, oEmbed, feeds, banners, más vendidos e
  IndexNow, y no se puede comprar. Al revocar, sus líneas salen del carrito.
- **Concesiones:** pendiente → aprobada, rechazada o revocada, con fecha, autor (obligatorio) y
  motivo (obligatorio al rechazar o revocar). Cada solicitud y cada decisión quedan en un historial
  (`{prefix}hwe_access_grant_log`) que no se sobrescribe. Quien fue rechazado o revocado vuelve a
  revisión manual aunque la tienda apruebe sola. Aprobación manual o automática por tienda; puede pedir fecha
  de nacimiento (≥ 18) y una declaración. Entran en la exportación y el borrado de datos de
  WordPress; nunca se guarda un documento.
- **Medios:** los de un producto con acceso de una tienda van a `uploads/hwe-restricted/<ámbito>/`
  con nombre no adivinable, se sirven solo en el host de la tienda (sitio de Caddy) y nunca por el
  dominio público ni por `/api/media`. Lo subido ANTES del requisito (producto nuevo, medioteca,
  importación REST) se mueve allí al guardar el requisito del producto, de su categoría o de la
  tienda, el ámbito, sus categorías o sus imágenes, con un sufijo aleatorio en cada fichero
  (también `-scaled`, el original y los tamaños). Al quitar el requisito o devolver el producto
  al principal, vuelven a la carpeta pública. Un adjunto compartido sigue al producto más
  restrictivo que lo use (nunca se publica mientras un restringido lo use), y borrar un producto
  restringido no publica sus medios. **Límite de la v1:** quien conozca la URL los abre sin
  concesión; los productos con acceso del sitio principal conservan su carpeta.
- **Página de acceso:** `/api/access` (estado y solicitud); la vista es de la instancia (el ejemplo
  vivo trae una mínima en `app/hwe-scope/[locale]/[scope]/access`). Responde 200 con `noindex` en un host
  cerrado.

## 4. Qué hace la instancia

- El árbol `app/hwe-scope/[locale]/[scope]/` es HERMANO de `app/[locale]/`, con su propio layout raíz
  (`<html>`): no hereda la cabecera, el menú, la analítica ni el JSON-LD del sitio principal, y su layout
  conoce el ámbito y su clase por parámetros. La ISR del principal no cambia.
- Las vistas de `app/hwe-scope/[locale]/[scope]/` (el ejemplo vivo trae una mínima). En un host
  cerrado: `closedPageMetadata()` y nada de JSON-LD ni Open Graph de producto
  (`structuredDataAllowed()`). Para URLs absolutas, `configForScope(config, ámbito)`.
- Su proveedor de analítica y su banner consultan `measurementAllowed`.
- Los filtros de correo, las ranuras de los programas y los productos de cada tienda.
- Un sitio de Caddy por tienda (`caddy/README.md`, «Tiendas por host») y sus orígenes en
  `HEADLESS_EXTRA_ALLOWED_ORIGINS`.

## 5. Encender y apagar

1. DNS y certificado de cada host (`caddy/README.md`).
2. `HWE_HOSTS` (y, si se quiere sesión compartida, `COOKIE_DOMAIN`) en el entorno del frontend;
   `HEADLESS_EXTRA_ALLOWED_ORIGINS` con los orígenes de las tiendas para WordPress.
3. Un sitio en `caddy/conf.d/` por tienda.
4. Recrear `frontend`, `wordpress` y `caddy`.

**Revertir:** vaciar `HWE_HOSTS` y recrear el frontend (todo vuelve al comportamiento de un solo
host; los pedidos marcados siguen en WordPress y sus clientes los ven al volver a encenderlo), y
quitar los sitios de `conf.d/`.

## 6. Pruebas en local con varios hosts

Objetivo: probar varios hosts con cookies de dominio padre sin tocar el DNS público ni el sistema.

1. **Dominio:** uno bajo `.test` (reservado, no está en la lista de sufijos públicos, así que acepta
   cookies de dominio): principal `shop.test`, tiendas `a.shop.test` y `b.shop.test`, cerrada
   `c.shop.test`. **No** `*.localhost`: los navegadores lo tratan como contexto especial y las
   cookies de dominio no son fiables.
2. **Pila:** el compose de producción en local con un proyecto propio
   (`docker compose -p <proyecto> -f docker-compose.prod.yml --env-file <env> up -d`), con
   `PUBLIC_DOMAIN=shop.test`, el mapa, `COOKIE_DOMAIN=.shop.test` si se prueba la sesión compartida y
   `HEADLESS_EXTRA_ALLOWED_ORIGINS` con las tiendas. Un sitio por tienda en `caddy/conf.d/`.
3. **TLS:** las cookies `Secure` y `__Host-` exigen HTTPS. Añade `tls internal` a cada sitio de
   prueba (la CA interna de Caddy) y usa `curl --cacert` con la raíz que Caddy deja en su volumen de
   datos (`/data/caddy/pki/authorities/local/root.crt`), o `-k` solo en pruebas.
4. **Resolución sin `/etc/hosts`:** `curl --resolve <host>:443:127.0.0.1 https://<host>/…`. El
   navegador (solo si hace falta una revisión visual) necesita cuatro líneas en `/etc/hosts`.
5. **Cookies:** un tarro de `curl` (`-c` y `-b`) compartido entre hosts reproduce lo que hace el
   navegador con `Domain=.shop.test` y con `__Host-`.
6. **Comprobaciones mínimas:**
   - host desconocido → 404; ruta fuera de la lista blanca → 404;
   - `robots.txt` del cerrado sin `Allow`; `X-Robots-Tag` y `Referrer-Policy: no-referrer` en sus
     páginas;
   - login en `a.shop.test`: con sesión compartida vale en `b.shop.test` y nunca en `c.shop.test`;
   - el carrito de `a` no aparece en `b` ni en el principal;
   - segunda petición a una página ISR del principal con `x-nextjs-cache: HIT`.
7. **Limpieza:** `docker compose -p <proyecto> down`. El Docker local puede ser compartido: no podes
   imágenes ni cachés globales.
