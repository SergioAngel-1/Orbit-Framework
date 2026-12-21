# Despliegue en producción

La plantilla separa **frontend** (Next.js) y **backend** (WordPress headless). Se
pueden desplegar juntos en un VPS con Docker, o separados (frontend en Vercel +
WordPress gestionado).

## Arquitectura de producción

```
Internet
    │
    ▼
[Caddy — TLS automático (Let's Encrypt)]
    │                │
    ▼                ▼
[Next.js :3000]  [WordPress :80]   ← solo accesibles por la red interna
    │                │
    ├── [Redis :6379]               ← rate-limit BFF + Object Cache WP
    └── [MariaDB :3306]
```

- **Caddy** termina TLS, maneja HTTP→HTTPS, sirve HTTP/3 (QUIC).
- El BFF (Next.js) llama a WordPress por la red interna Docker, sin pasar por Caddy.
- Solo Caddy tiene puertos públicos (80 y 443).

**Redes.** El compose de producción separa tres capas: `edge` (Caddy ↔ frontend),
`app` (Caddy ↔ frontend ↔ WordPress, con salida a Internet para WordPress, el BFF y
wp-cli/wp-cron) y `data`, **interna**: solo db, redis y sus consumidores. Caddy no está
en `data`, así que no puede resolver ni alcanzar `db:3306` o `redis:6379`; un contenedor
comprometido en la capa pública no llega a la base de datos ni al Redis que guarda
revocaciones, rate-limit e idempotencia. Lo fijan `docker-compose.prod.yml` y
`frontend/tests/unit/deploy-config.test.ts`.

---

## Opción A — VPS con Docker Compose (recomendada)

### 1. Preparar el servidor

```bash
# Ubuntu 22.04+
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
newgrp docker
```

### 2. Clonar el repositorio y configurar el entorno

```bash
git clone https://github.com/tu-org/headless-web-ecosystem.git
cd headless-web-ecosystem

# Copiar la plantilla de producción
cp .env.prod.example .env.prod
nano .env.prod         # completar TODOS los secretos antes de continuar

# Directorio de copias: lo escriben el contenedor `backup` (root SIN CAP_DAC_OVERRIDE,
# así que tiene que ser el dueño) y el panel de WordPress (gid 33).
mkdir -p backups
sudo chown root:33 backups && sudo chmod 2770 backups

# Medios: WordPress (www-data, uid 33) crea `uploads/AAAA/MM` en este bind mount.
mkdir -p backend/wp-content/uploads
sudo chown -R 33:33 backend/wp-content/uploads
```

Si la instancia no lleva todos los módulos del framework, deja también en este clon solo los
elegidos (la clave `modules` de `backend/scripts/instance.config.json`; ver
`docs/CREATE_INSTANCE.md`, «Módulos»): `node tools/modules.mjs apply` (necesita Node ≥ 20 en el
servidor; sin él, WordPress oculta igual los no elegidos tras `wp hwe setup`). Es una preferencia del
clon: los `git pull` siguientes la respetan.

Con otros permisos nada se rompe a la vista de inmediato, pero no hay copias ni subidas: por eso el
contenedor `backup` no arranca si no puede escribir en `./backups` (`docker logs` dice el comando) y
`setup.sh` aborta si www-data no puede escribir en `uploads/`. Con `2770`, el cron del host que sube las
copias fuera del servidor tiene que correr como root (o con un usuario del grupo 33).

Claves a generar:
```bash
# GRAPHQL_JWT_AUTH_SECRET_KEY
openssl rand -base64 64
# CSRF_SECRET
openssl rand -base64 32
# WC_WEBHOOK_SECRET
openssl rand -hex 32
# HWE_REVALIDATION_SECRET
openssl rand -hex 32
```

`PAYMENT_PROVIDER` debe ser una pasarela **real** (`wompi`, `avalpay`, …): `noop` es solo
de pruebas, el arranque de producción lo rechaza y su webhook responde 404. En producción no
se usa `NOOP_INTEGRITY_SECRET`: no lo generes ni pongas el literal público del repositorio.

### 3. Construir la imagen del frontend

```bash
# Construye con los argumentos que el build CONGELA (WORDPRESS_PUBLIC_URL, la URL del
# sitio, la CSP de analítica…): compose los toma de .env.prod.
docker compose -f docker-compose.prod.yml --env-file .env.prod build frontend
# La imagen queda como FRONTEND_IMAGE (por defecto hwe-frontend:prod).
```

Sin `WORDPRESS_PUBLIC_URL` el build **falla pronto y con un mensaje claro**: ese valor se
hornea en la CSP (`img-src`) y en los `remotePatterns` de `next/image`, y pasarlo solo al
contenedor en runtime no tiene efecto. El build no alcanza la red interna de WordPress: el
prerender usa la configuración por defecto y las páginas se regeneran con el contenido real
al primer acceso (ISR). Tras cada despliegue hay que **revalidar y calentar la caché**
(el workflow de CD ya lo hace):

```bash
WARM_ENV_FILE=.env.prod sh backend/scripts/warm-cache.sh https://tienda.mi-dominio.com
```

**Por qué hace falta revalidar.** Las páginas estáticas/ISR (portada, tienda, catálogo…) salen
del build con datos vacíos y Next las da por **frescas** durante su ventana de revalidación
(300 s): un `GET` devuelve `x-nextjs-cache: HIT` con la página vacía y no la regenera. Por eso
el script, antes de pedir nada, manda un `POST /api/revalidate` firmado con `{"tag":"*"}`
(todas las etiquetas del núcleo y de la instancia; HMAC-SHA256 en hex con `sha256=`, la firma
de `HWE_REVALIDATION_SECRET`) y pide cada ruta clave dos veces: la primera sirve lo viejo y
dispara la regeneración, la segunda comprueba. El secreto lo lee de `HWE_REVALIDATION_SECRET`
o, si no está en el entorno, de `WARM_ENV_FILE`; no lo imprime. Sin secreto avisa y solo
calienta, y las páginas del build pueden salir vacías hasta 5 minutos. Las páginas generadas
bajo demanda (fichas fuera del prerender) no tienen el problema.

**Tras un despliegue manual** (sin CD), desde la raíz del repo en el servidor, lanza la orden de
arriba. Si solo quieres revalidar, sin calentar:

```bash
WARM_ENV_FILE=.env.prod WARM_KEY_ROUTES=0 WARM_MAX_URLS=1 WARM_OFFSET=999999 \
  sh backend/scripts/warm-cache.sh https://tienda.mi-dominio.com
```

Con el sitio en `noindex` (entorno de pruebas) el sitemap sale vacío a propósito: el script lo
avisa y calienta solo `WARM_ROUTES`.

Para un catálogo grande o una máquina justa: `PRERENDER_LONG_TAIL=none` deja fichas y entradas
para ISR bajo demanda, y `BUILD_GRAPHQL_TIMEOUT_MS` / `BUILD_STATIC_PAGE_TIMEOUT` /
`BUILD_STATIC_MAX_CONCURRENCY` acotan el ritmo del build (ver `.env.prod.example`).

### 3 bis. Crear el volumen de la base de datos (una sola vez)

La base de datos vive en un volumen **externo**: `docker compose down -v` no lo borra, y si
falta, `up` **falla** en vez de arrancar la tienda con una base de datos vacía (lo que pasaba
al clonar el repo en otra ruta o usar otro `-p`, porque el nombre del volumen salía del
nombre del proyecto).

```bash
docker volume create hwe_db_data      # o el nombre que pongas en HWE_DB_VOLUME
```

Si ya tenías una instalación, **no crees uno nuevo**: pon en `HWE_DB_VOLUME` el nombre del tuyo
(`docker volume ls | grep db_data`, suele ser `<directorio>_db_data`).

### 4. Primer arranque: instalar WordPress

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
    run --rm wpcli
```

Esto instala WordPress, WooCommerce, WPGraphQL, JWT Auth y el Redis Object Cache.

### 5. Generar las claves de WooCommerce

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
    run --rm --entrypoint /bin/sh wpcli /scripts/generate-woo-keys.sh
# Copiar WC_CONSUMER_KEY / WC_CONSUMER_SECRET en .env.prod
```

### 6. Levantar la pila completa

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
# Verificar estado:
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
# Logs:
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f caddy
```

### 7. Verificar el despliegue

```bash
curl -I https://tienda.mi-dominio.com/api/health
# Esperado: HTTP/2 200

curl -s https://tienda.mi-dominio.com/api/health | jq .
# Esperado: { "status": "ok", ... }
```

### 8. Despliegue continuo (opcional, `.github/workflows/cd.yml`)

Con un tag `v*`, el CD construye la imagen del frontend, la publica en GHCR y despliega por SSH
(variables y secretos, en la cabecera de `cd.yml`). Lo que espera del servidor:

- **El clon de este paso 2 en `DEPLOY_PATH`, con la pila ya arrancada una vez** (pasos 3 bis a 6) y
  capaz de hacer `git fetch` (en un repositorio privado, una deploy key de solo lectura). El CD
  hace `git fetch --tags` y deja el checkout en el commit desplegado (`git checkout --detach`;
  `git status` dirá *HEAD detached*). **Falla si hay cambios locales en ficheros versionados**:
  lo que se cambie en el servidor va al repositorio. Los ignorados (`.env.prod`, `backups/`) y
  los módulos retirados con `tools/modules.mjs` no cuentan.
- **Los ficheros de Compose salen de `COMPOSE_FILE` en `.env.prod`**, nunca de un `-f`. Una
  instancia con capa propia pone ahí `COMPOSE_FILE=docker-compose.prod.yml:docker-compose.<capa>.yml`;
  sin la variable, `docker-compose.prod.yml`. Para que el job `config` de CI valide esa
  combinación, ponla también en el `.env.prod.example` del repositorio o en la variable de
  repositorio `COMPOSE_FILE_PROD`.
- **Antes de tocar la pila** comprueba `docker compose config`, que `ADMIN_DOMAIN` no esté vacía si
  hay un `caddy/conf.d/*.caddy` que la usa, y `caddy validate` con los montajes y variables del
  contenedor. Si algo falla, vuelve el checkout a donde estaba y la pila no cambia.
- **Smoke check:** `/api/health?ready=1` es obligatorio. `/`, `/robots.txt` y `/sitemap.xml`
  deben responder por debajo de 400; tras la basic auth de un entorno de pruebas (401), se saltan
  con un aviso salvo que el entorno de GitHub tenga el secreto `SMOKE_BASIC_AUTH`
  (`usuario:clave`), y entonces un 401 es un fallo.
- **Volver atrás:** Actions → CD → «Run workflow» con «Use workflow from» = el tag anterior e
  `image_tag` = ese tag (checkout e imagen de la misma versión, sin build).

A mano, lo equivalente es `git fetch --tags && git checkout --detach vX.Y.Z` y los comandos
del paso 6 sin `-f` (`docker compose --env-file .env.prod up -d --remove-orphans`).

---

## Opción B — Frontend en Vercel + WordPress gestionado

1. Conecta el repo a Vercel; **Root Directory = `frontend`**.
2. Define las variables de entorno en el panel de Vercel (sin `NEXT_PUBLIC_` para secretos).
   - `WORDPRESS_INTERNAL_API_URL` → URL pública de tu WordPress (sin /graphql).
   - `WC_API_URL`, `WC_STORE_API_URL`, `WC_CONSUMER_KEY`, `WC_CONSUMER_SECRET`.
   - `REDIS_URL` → [Upstash Redis](https://upstash.com) (compatible con ioredis en serverless).
3. Despliega WordPress en hosting gestionado con los plugins del `setup.sh`.
   Copia `backend/wp-content/mu-plugins/` al servidor.
4. Configura los webhooks de WooCommerce (ver §Webhooks más abajo).

> Sin Caddy no hay tope de proxy, pero no hace falta: el BFF corta cada cuerpo por
> bytes (`lib/api/body.ts`) con **413** —64 KiB en JSON y 256 KiB en webhooks—, así que
> el límite que imponga la plataforma es solo una segunda red de seguridad.

---

## Panel de WordPress en su propio host (opcional)

Para dejar el dominio público íntegramente al frontend y servir el panel en
`admin.<dominio>`: ver `caddy/README.md` (DNS, `ADMIN_DOMAIN`, `siteurl` y cómo revertir).
Los medios no se mudan, así que el frontend no se reconstruye.

## Configuración de Caddy

El `Caddyfile` en la raíz del repositorio enruta automáticamente:

| Ruta | Destino |
|------|---------|
| `/api/*` | Next.js (BFF), con un tope de cuerpo propio de **1 MB** |
| `/wp-admin/*`, `/wp-login.php` | WordPress (panel de admin) |
| `/wp-json/*` | WordPress (REST API / webhooks) |
| `/graphql` | WordPress (GraphQL endpoint) |
| `/wp-content/uploads/*` | Caddy desde disco (caché de un año), salvo `.php` y carpetas privadas: 404 |
| `/wp-content/*` (resto) | Caddy desde disco solo assets de navegador; `.php` a WordPress; lo demás, 404 |
| Todo lo demás | Next.js (frontend) |

El `Caddyfile` aplica un `request_body max_size 130MB` global para las subidas de la
medioteca, pero `/api/*` tiene su propio bloque con **1 MB**: son JSON y webhooks, no
medios. Es una segunda red de seguridad; la aplicación ya responde **413** por encima de
64 KiB (JSON) o 256 KiB (webhooks) con `lib/api/body.ts`.

### IP real detrás de un CDN

El rate-limit del BFF y el de WordPress toman la IP del cliente de `X-Forwarded-For`, contando
`TRUSTED_PROXY_COUNT` saltos desde el final (Compose la pasa al frontend y, como
`HWE_TRUSTED_PROXY_COUNT`, a WordPress). Con solo Caddy delante vale `1`. Con un **CDN en modo
proxy** delante de Caddy (dos saltos), ponla a `2` **y** declara los rangos del CDN como
proxies de confianza de Caddy (`trusted_proxies static <rangos>` dentro de `servers { … }` en
el bloque global del `Caddyfile`): sin eso, Caddy descarta el `X-Forwarded-For` que trae el CDN
y lo sustituye por la IP del borde, y con `2` el rate-limit seguiría viendo esa IP. El núcleo
solo lee `X-Forwarded-For`: la cabecera propia del CDN con la IP real (la que documente cada
proveedor) no se usa; los CDN habituales añaden esa IP a `X-Forwarded-For`, que es lo que hace
falta.

### Qué publica `/wp-content/*`

Caddy lee `wp-content` del disco, así que decide él qué es público (no mira los `.htaccess`):

- **Fuera de `uploads/`**, lista blanca: `css js mjs map png jpg jpeg gif webp avif svg ico woff woff2 ttf otf
  eot mp4 webm mp3 ogg`, más `plugins/woocommerce/sample-data/sample_tax_rates.csv` (enlazado desde wp-admin).
  Los `.php` van a Apache. Todo lo demás (`.json`, `.txt`, `.md`, `.xml`, `.log`, sin extensión, dotfiles,
  carpetas) responde **404**.
- **En `uploads/`** se sirve cualquier tipo de fichero, salvo `.php`, dotfiles, `wc-logs/`,
  `woocommerce_uploads/`, `woocommerce_transient_files/` y `wc-imports/` (**404**).

Si un plugin o tema necesita que el navegador pida otro tipo de fichero de su carpeta (p. ej. `.json` o
`.wasm`), ponlo en `uploads/`, sírvelo desde PHP o añade su **ruta exacta** a `@wp_asset` en el `Caddyfile` (y
en `caddy/conf.d/admin.caddy`). Un plugin que proteja su carpeta de `uploads/` solo con `.htaccess` no queda
protegido: añádela a `@uploads_private`. Los `route` de esos bloques no son decorativos: entre `handle`
hermanos Caddy no respeta el orden escrito.

Variables de entorno que consume el `Caddyfile`:
- `PUBLIC_DOMAIN` — dominio sin protocol (ej. `tienda.mi-dominio.com`).
- `ACME_EMAIL` — email para notificaciones de Let's Encrypt.

---

## Redis Object Cache (WordPress)

El plugin **Redis Cache** (por Till Krüss) convierte a Redis en el Object Cache de WordPress,
reduciendo las consultas a la BD hasta un 90 % en catálogos y páginas de admin. Se instala
automáticamente en `setup.sh` y se activa con las constantes:

```php
define( 'WP_REDIS_HOST', 'redis' );
define( 'WP_REDIS_PORT', 6379 );
define( 'WP_CACHE', true );
```

Estas constantes se inyectan via `WORDPRESS_CONFIG_EXTRA` en ambos composes. El panel de WP
admin muestra el estado en **Ajustes → Redis**.

### Cliente: PhpRedis (extensión nativa)

Los tres contenedores que cargan WordPress (`wordpress`, `wpcli` y `wp-cron`) usan imágenes
propias —la oficial más la extensión PhpRedis— que Compose construye en el servidor
(`pull_policy: build`; `backend/docker/wordpress/` y `backend/docker/wp-cli/`). La imagen oficial
no trae la extensión y Redis Object Cache caía a Predis, un cliente en PHP puro: medido en
producción, unas 42 llamadas a Redis por arranque de WordPress costaban ~40 ms por petición.

- **Sin `WP_REDIS_CLIENT`.** Redis Object Cache 2.8.0 elige PhpRedis solo si la extensión está
  cargada (`class_exists('Redis')`) y, si no, Predis. Forzar `phpredis` con la constante convierte
  la falta de la extensión (una imagen sin reconstruir, WordPress nativo en el modo híbrido) en un
  error fatal en cada petición: el plugin hace `new Redis()` y su `catch (Exception)` no atrapa el
  `Error` de clase inexistente.
- **Mismas claves y valores.** El prefijo (`WP_REDIS_PREFIX`) y la serialización los pone el propio
  plugin, no el cliente, así que lo escrito con Predis se lee con PhpRedis y al revés, y el *flush*
  selectivo (`WP_REDIS_SELECTIVE_FLUSH`, un script Lua con `SCAN` sobre `hwe-wp:*`) se comporta
  igual. No hace falta vaciar la caché al cambiar; si se hace, `wp cache flush` solo borra
  `hwe-wp:*`.
- **Versión fijada.** PhpRedis va fijado con su SHA-256 en los dos Dockerfile, con la misma versión
  en ambos (lo comprueba `frontend/tests/unit/wordpress-images.test.ts`). El build descarga de
  `pecl.php.net` (y la imagen de CLI, paquetes de Alpine): necesita Internet.

Comprobación tras desplegar:

```bash
docker exec <prefijo>_wordpress php -r 'echo phpversion("redis"), PHP_EOL;'   # → 6.3.0
docker exec <prefijo>_wp_cron wp --allow-root redis status | grep -i client   # → PhpRedis (v6.3.0)
```

### Persistencia de Redis en producción

El servicio `redis` de `docker-compose.prod.yml` corre como el usuario `redis` de la imagen
(`user: redis`) con `cap_drop: [ALL]`, `read_only: true` y `/data` en el volumen `redis_data`,
y guarda una instantánea (`dump.rdb`) cada 15 min si hubo cambios. Sin `user:`, el entrypoint no
puede soltar privilegios sin `SETUID`/`SETGID`, el proceso quedaba como root sin permiso para
escribir en `/data` y cada `bgsave` fallaba con `Permission denied` (la caché se perdía en cada
reinicio). Comprobación tras desplegar:

```bash
docker exec <prefijo>_redis redis-cli INFO persistence | grep rdb_last_bgsave_status   # → ok
```

Un volumen existente no necesita migración (se creó con propietario `redis`). Solo si arrancaba
en bucle con `can't open the RDB file dump.rdb for reading: Permission denied` —un `dump.rdb`
heredado de otra configuración, propiedad de root y con modo `600`— corrígelo una vez con
`docker run --rm --user root -v <volumen_redis_data>:/data redis:8.10-alpine chown redis:redis /data/dump.rdb`
(o bórralo: es caché reconstruible).

---

## Backups

### Automáticos (contenedor `backup` en docker-compose.prod.yml)

El servicio `backup` usa una imagen propia construida desde
`backend/docker/backup/Dockerfile`, que ya incluye `mariadb-client` y `jq`. Así el contenedor
no necesita salida a Internet (vive solo en la red interna `data`) y no intenta instalar nada
en cada arranque. Compose la construye con `up -d`; para hacerlo explícito:
```bash
docker compose -f docker-compose.prod.yml build backup
```
Programa un backup diario a las **03:00 UTC** via cron. Respaldo:
- `backups/db-YYYYMMDD-HHmmss.sql.gz` — volcado completo de MariaDB.
- `backups/uploads-YYYYMMDD-HHmmss.tar.gz` — medios de `wp-content/uploads`.
- Retención: `BACKUP_RETAIN_DAYS` días (por defecto 14 en prod, configurable en `.env.prod`).

Ver logs del backup (cada copia, programada o manual, deja ahí su resultado **y sus fallos**;
el cron escribe al stdout del contenedor, no a un archivo interno):
```bash
docker logs hwe_backup   # con HWE_CONTAINER_PREFIX, el nombre lleva ese prefijo
ls -lt backups/ | head   # una copia nueva por día: si no aparece, el cron no corrió
```

El contenedor `backup` conserva `cap_drop: ALL` salvo `SETUID` y `SETGID`, que `crond` necesita
para lanzar cada tarea; sin ellas el cron no ejecuta nada y no avisa. Sus scripts van montados
en solo lectura y el job se lanza con `/bin/sh`, sin depender del bit de ejecución.

### Manuales (host → contenedor)

```bash
sh backend/scripts/backup.sh ./backups
```

### Cifrado y copia fuera del servidor

El contenedor `backup` cifra cada copia con `age` (`BACKUP_AGE_RECIPIENTS`, claves públicas) y
la sube con `rclone` (`BACKUP_RCLONE_REMOTE`) si se configuran; la subida necesita la capa
`docker-compose.backup-offsite.yml` en `COMPOSE_FILE`, que da al contenedor una red de salida
propia y monta `./rclone/rclone.conf` en solo lectura. La imagen trae los dos binarios
(`backend/docker/backup/Dockerfile`): tras actualizar, `docker compose build backup`. Sin
configurar, las copias salen en claro y solo locales, y el contenedor lo avisa al arrancar y en
cada corrida. Puesta en marcha, retención remota y prueba de restauración: `docs/RUNBOOK.md` §1
y §2.

Si prefieres no dar salida al contenedor, deja `BACKUP_RCLONE_REMOTE` vacío y sube desde el cron
del host solo lo cifrado:

```bash
30 4 * * * rclone copy /ruta/proyecto/backups remote:mi-bucket/copias --include '*.age'
```

### Restaurar la BD

Con `backend/scripts/restore.sh` (comprueba los archivos antes de tocar nada y descifra las
copias `.age` con `--identity`): `docs/RUNBOOK.md` §2.

---

## Webhooks de WooCommerce

En **WooCommerce → Ajustes → Avanzado → Webhooks**:

| Nombre | Evento | URL de entrega | Secreto |
|--------|--------|---------------|---------|
| Revalidar catálogo | Producto creado + Producto actualizado | `https://tu-dominio/api/revalidate` | `WC_WEBHOOK_SECRET` |

Al integrar una pasarela de pago, configúrala para enviar eventos a:
`https://tu-dominio/api/payments/webhook/<provider>`

---

## HTTPS y cabeceras de seguridad

- Caddy gestiona certificados Let's Encrypt automáticamente (renovación incluida).
- La aplicación emite HSTS con `max-age=63072000` en producción.
- Objetivo: **A+** en [securityheaders.com](https://securityheaders.com).
- Verifica con: `curl -I https://tu-dominio/`

---

## Observabilidad

- **Logs**: pino emite JSON estructurado por stdout → Docker Compose → tu plataforma (Loki, Datadog, CloudWatch).
- **Errores**: pega el DSN de Sentry en Control Center → Servicios y privacidad (o define `SENTRY_DSN`); ver `docs/OBSERVABILITY.md` §2.1.
- **Uptime**: monitoriza `GET /api/health` desde un servicio externo (UptimeRobot, Better Uptime).

---

## Checklist previo a producción

- [ ] `PUBLIC_DOMAIN` y `ACME_EMAIL` configurados en `.env.prod`.
- [ ] Todos los secretos generados (no los valores de ejemplo del template).
- [ ] Imagen del frontend construida (`docker build --target prod`).
- [ ] `npm run build` y `npm run test` verdes en CI.
- [ ] WordPress instalado y Redis Object Cache activo (verde en el panel de WP).
- [ ] HTTPS forzado y cabeceras verificadas (≥ A en securityheaders.com).
- [ ] Claves WooCommerce (`ck/cs`) generadas y en `.env.prod`.
- [ ] Webhooks de WooCommerce configurados y firmados.
- [ ] Backup inicial ejecutado y probada la restauración.
- [ ] Copias cifradas (`BACKUP_AGE_RECIPIENTS`) y fuera del servidor (`BACKUP_RCLONE_REMOTE` o cron del host).
- [ ] Pasarela de pago real integrada y probada en sandbox.
- [ ] Plugin HWE Control Center configurado desde wp-admin.
