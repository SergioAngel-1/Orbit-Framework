# Caddy — sitios opcionales

El `Caddyfile` de la raíz sirve el dominio público (frontend + WordPress). Los
archivos `*.caddy` de `caddy/conf.d/` se importan además (el contenedor monta esa
carpeta en `/etc/caddy/conf.d`). Sin archivos, no cambia nada.

## Extender el sitio público o el panel sin copiar el `Caddyfile`

Los `*.caddy` de `caddy/site.d/` se importan **dentro** del sitio público, y los de `caddy/admin.d/`
dentro del host del panel (`admin.caddy`). Sirven para lo que no es un sitio nuevo: basic auth en un
entorno de pruebas, retirar o añadir una ruta… Un segundo bloque con el mismo host en `conf.d/` chocaría.
Son ficheros de la instancia (`tools/boundaries.json`): el framework no los toca al actualizar.

- Basic auth: `cp caddy/site.d/basic-auth.caddy.example caddy/site.d/basic-auth.caddy` y define
  `BASIC_AUTH_USER` y `BASIC_AUTH_HASH` (instrucciones en el propio fichero). Deja fuera `/api/*`
  (webhooks de pasarela y el `health` del CD).

## Panel de WordPress en `admin.<dominio>` (opcional)

Deja el dominio público íntegramente al frontend y mueve `/wp-admin` y el login a
su propio host. Los **medios** no se mudan: se siguen sirviendo desde el dominio
público (`WP_CONTENT_URL`), así que el frontend no se reconstruye.

1. **DNS**: un registro `A`/`AAAA` para `admin.<dominio>` hacia el servidor.
2. `.env.prod`: `ADMIN_DOMAIN=admin.tienda.com`.
3. `cp caddy/admin.caddy.example caddy/conf.d/admin.caddy`.
4. `siteurl` de WordPress al subdominio (y `home` NO se toca):
   `docker compose -f docker-compose.prod.yml run --rm --entrypoint wp wpcli --path=/var/www/html option update siteurl https://admin.tienda.com`
5. Comprueba la configuración **antes** de recrear Caddy (el contenedor que sirve no se toca):
   `docker compose --env-file .env.prod run --rm --no-deps -T --entrypoint caddy caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile`
   y, si dice `Valid configuration`, `docker compose --env-file .env.prod up -d caddy`
   (recarga el `Caddyfile`). Sin `-f`: los ficheros de Compose salen de `COMPOSE_FILE` en
   `.env.prod`, también las capas de la instancia.

> ⚠ **`ADMIN_DOMAIN` es obligatoria mientras exista `conf.d/admin.caddy`.** Vacía, Caddy no
> arranca y cae todo el sitio, no solo el panel («server block without any key is global
> configuration»). El CD lo detecta antes de tocar la pila y no despliega; a mano, el
> `caddy validate` del paso 5 da el mismo error sin cortar nada.

> ⚠ **El paso 4 y el redirect del `Caddyfile` van emparejados.** Con `siteurl`
> todavía en el dominio público, WordPress devolvería al visitante a un dominio que
> redirige al subdominio: bucle. Para **revertir**, retira `caddy/conf.d/admin.caddy`, quita
> `ADMIN_DOMAIN` y vuelve a poner `siteurl` al dominio público, todo a la vez.

Añade el host a `HEADLESS_ALLOWED_ORIGINS` solo si algo del panel hace peticiones
cross-origin al BFF (no es lo habitual).

## Qué publica `/wp-content/*`

Los dos ficheros llevan el mismo cierre (`handle /wp-content/*` con un `route`; detalle en
`docs/DEPLOYMENT.md`, «Qué publica `/wp-content/*`»): solo assets de navegador fuera de `uploads/`, y **404** a
`.php`, dotfiles y carpetas privadas dentro. La única diferencia en el host del panel es que la medioteca que no
es un asset (un PDF, un JSON) y los `.php` de plugins se piden a Apache, como antes.

Si ya habías copiado el ejemplo a `conf.d/admin.caddy`, vuelve a copiarlo tras actualizar: sin ello ese host
sigue publicando todo.

## Ficheros raíz de WordPress que responden 404

`Caddyfile` y `caddy/admin.caddy.example` cierran los ficheros raíz de WordPress que
el núcleo no usa: `xmlrpc.php`, `wp-signup.php`, `wp-activate.php`,
`wp-links-opml.php`, `wp-trackback.php`, `wp-mail.php` y `wp-comments-post.php`
(bloque `handle @unused_root_files`). Importa sobre todo en el host del panel, que
manda todo a `wordpress:80`: en sitio único, `wp-signup.php` y `wp-activate.php`
redirigen al registro con `wp_redirect( wp_registration_url() )`, y con
`HWE_LOGIN_SLUG` esa URL ya lleva el slug del login, así que el `Location` lo
descubría sin probar credenciales. El mu-plugin `hwe-login-slug.php` también les
responde 404 (y el host público, que envía todo lo demás a Next.js, ya no reenvía
esas peticiones al frontend). Si una instancia necesita alguno —por ejemplo,
comentarios nativos—, quita su ruta de ese bloque; lo mismo `wp-signup.php` y
`wp-activate.php` en una instalación multisite (el framework es de sitio único).

## Tiendas por host (`HWE_HOSTS`)

Cada tienda de `HWE_HOSTS` (ver `docs/HOSTS.md`) necesita su sitio en Caddy:

1. **DNS**: un registro `A`/`AAAA` para el host de la tienda (o un comodín `*.dominio`).
2. Copia el ejemplo a `caddy/conf.d/<ámbito>.caddy` y cambia el host:
   - tienda normal: `store.caddy.example`;
   - tienda cerrada (`"class": "closed"`): `store-closed.caddy.example`, que además pisa
     `Referrer-Policy: no-referrer` y `X-Robots-Tag: noindex, nofollow` en todo, no publica
     iconos, manifiesto ni `security.txt` y sirve los medios restringidos de esa tienda
     (`/wp-content/uploads/hwe-restricted/<ámbito>/`). Cambia el ámbito en esa ruta.
3. `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d caddy`.

Los dos ejemplos solo sirven el **frontend**: WordPress (`/wp-admin`, el login, `/wp-json`,
`/graphql`, los ficheros raíz) responde 404 en el host de una tienda.

**Apagar una tienda** (dos niveles): quitar su archivo de `conf.d/` y recargar Caddy (el host deja
de responder) y quitarla de `HWE_HOSTS` (el frontend la trata como host desconocido: 404).

### Certificado comodín

Por defecto Caddy pide un certificado por host, y cada uno queda en los registros públicos de
Certificate Transparency (el host de una tienda cerrada sería público). Para un comodín
`*.dominio` hace falta el desafío DNS. Dos vías genéricas:

- **Certificado montado.** Emítelo fuera de Caddy (por ejemplo con Certbot y el plugin de tu
  proveedor de DNS), déjalo en `caddy/certs/` (montado en `/etc/caddy/certs`, ignorado por git) y
  usa `tls /etc/caddy/certs/<cert> /etc/caddy/certs/<clave>` en el sitio. La renovación es tuya
  (un temporizador que renueve y recargue Caddy).
- **Imagen de Caddy con módulo DNS.** Construye una imagen con `xcaddy` y el módulo
  `caddy-dns/<proveedor>`, ponla en `CADDY_IMAGE` y la credencial en `CADDY_DNS_TOKEN`, y usa
  `tls { dns <proveedor> {env.CADDY_DNS_TOKEN} }` en el sitio. Caddy renueva solo.

Sin `CADDY_IMAGE` ni nada en `caddy/certs/`, todo sigue como antes.
