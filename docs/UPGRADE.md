# Actualizar una instancia con los cambios del framework

> El framework y cada instancia comparten historia de git: una instancia ES un clon del
> framework que divergió. Este documento define **qué rutas siguen siendo del framework**
> (se actualizan) y **cómo traer sus cambios** sin pisar el código de la instancia.

## 1. Qué es núcleo (se actualiza) y qué es instancia (no se toca)

> **Fuente única: `tools/boundaries.json`.** Las listas de esta sección son su resumen legible. El
> manifiesto lo leen la regla de frontera de ESLint y `tools/upgrade-check.mjs` (§3), y un test
> comprueba que esta lista y el manifiesto no divergen. Las rutas propias de tu instancia que no
> encajan aquí (scripts de operación, una config sembrada con otro nombre) se declaran en
> `tools/boundaries.local.json`, que es de la instancia y se evalúa antes que el del framework:
>
> ```json
> { "rules": [{ "path": "ops/**", "owner": "instance" }] }
> ```

**Núcleo del framework** — en una actualización, la versión del framework gana:

- `backend/**` (mu-plugins, tema headless, scripts, config)
- `frontend/src/lib/**`
- `frontend/src/app/api/**`
- `frontend/src/components/ui/**`
- `frontend/src/proxy.ts`, `frontend/src/instrumentation.ts`
- `frontend/next.config.mjs`, `frontend/eslint.config.mjs`, `frontend/vitest.config.ts`
- `docker-compose.yml`, `docker-compose.prod.yml`, `Caddyfile`
- `.github/workflows/**`
- `docs/**` (salvo notas propias de la instancia)
- `frontend/tests/unit/**` (tests del núcleo)
- `FRAMEWORK_VERSION` y `CHANGELOG.md` (la release del framework de la que parte la instancia)

- `backend/wp-content/plugins/hwe-*` (los módulos del framework, salvo los `hwe-instance-*`)

**Instancia** — la actualización NUNCA debe tocarlo (si un merge lo toca, resuelve a favor
de lo local):

- `backend/wp-content/mu-plugins/instance/**` y `backend/wp-content/plugins/hwe-instance-*/`
  (el framework solo versiona el `README.md` de la primera)
- `frontend/src/instance/**` (`registry.ts`, `config.d.ts`, `lib/`)
- `frontend/src/app/api/instance/**` (rutas BFF de la instancia; el framework solo versiona su
  `README.md`)
- `frontend/tests/e2e/instance/**` (E2E de la instancia; el framework solo versiona su
  `README.md` y no ejecuta sus specs: `playwright.config.ts` ignora esa carpeta)
- `frontend/src/components/**` (salvo `ui/`)
- `frontend/src/app/[locale]/**`
- `frontend/src/i18n/messages/**`
- `backend/scripts/instance.config.json` (no versionado) y cualquier contenido/branding

**Zona gris (revisar a mano):** `frontend/package.json` (el framework puede subir versiones de
dependencias del núcleo; la instancia puede haber añadido las suyas) y
`frontend/src/i18n/routing.ts` (**solo** la lista `locales` y su `defaultLocale`: una instancia
de un solo idioma deja `locales: ["es"]`; ver `docs/CREATE_INSTANCE.md`, «Instancia de un solo
idioma») y `.gitignore` (la instancia quita las líneas que ignoran sus carpetas de instancia para
versionarlas). También los E2E del *starter*, `frontend/tests/e2e/*.spec.ts`: recorren sus
vistas, que son tuyas, y el CI de una instancia no los ejecuta (solo `tests/e2e/instance/`).
Adaptarlos a tu rediseño no cuenta como deriva; si un merge choca, decide a mano.

`.github/workflows/**` **no** es zona gris aunque tu instancia tenga su propio CI: sigue siendo
núcleo y no se edita. Para que el CI del núcleo no falle ni pruebe otra cosa en tu repositorio,
declara la variable de repositorio `HWE_INSTANCE=true` (`docs/CREATE_INSTANCE.md`, «CI de la
instancia»): salta la puerta anti-instancia —persigue tus propios tokens— y el job «contrato»,
que pisaría tu `registry.ts`. Es fail-closed: sin ella, el CI se comporta como el del framework.

## 2. Preparación (una vez por instancia)

```bash
git remote add framework <URL-del-repo-del-framework>
git fetch framework --tags
```

## 3. Procedimiento de actualización

1. Lee `CHANGELOG.md` del framework entre tu versión y la nueva (los tags `vX.Y.Z` delimitan).
   Las entradas marcadas **BREAKING** requieren acción manual descrita en la propia entrada. Para
   **v1 → v2** sigue la guía de §5.
2. Comprueba antes de fusionar: `node tools/upgrade-check.mjs vX.Y.Z`. Hace el merge en una rama
   temporal, lo aborta y deja el árbol como estaba. Avisa de los archivos del núcleo que tu instancia
   cambió (deriva) y clasifica cada conflicto con el manifiesto de §1: instancia → gana lo local, zona
   gris → a mano, núcleo o sin listar → sale con 1. Si un conflicto «sin listar» es una ruta tuya,
   decláralo en `tools/boundaries.local.json`; si es del núcleo, mueve tu cambio a una ruta de
   instancia o propónlo al framework. Usa el script de la release nueva si ya la tienes
   (`git show vX.Y.Z:tools/upgrade-check.mjs`) o el de tu árbol.
3. Crea una rama (`git checkout -b chore/framework-vX.Y.Z`) y trae los cambios: `git merge vX.Y.Z`
   (merge del tag, no de `framework/main`: actualiza siempre a una release, nunca a trabajo en
   curso).
4. Resuelve conflictos con la regla de §1: rutas de núcleo → versión del framework; rutas de
   instancia → versión local; zona gris → a mano.
5. Verifica. Desde `frontend/`: `npm ci && npm run lint && npm run type-check &&
   npm run i18n:check && npm run test && npx next build`. Desde `backend/`: `composer test`.
6. Con la pila levantada: `sh backend/scripts/verify-security.sh`, `verify-modules.sh` (y
   `verify-integration.sh` si usas `external-integration`), `node examples/minimal-consumer/index.mjs`,
   `node tools/doctor.mjs` (origen de la marca, recuperación de contraseña, sitemap, JSON-LD de
   producto y 404 real: sale con 1 si hay algún fallo) y una prueba de humo manual (login, carrito,
   checkout). Despliega como cualquier otro cambio (`docs/DEPLOYMENT.md`).

### 3.1 Instancia creada sin el historial del framework

Hasta la v2.1.0, `docs/CREATE_INSTANCE.md` mandaba reiniciar el historial (`rm -rf .git && git
init`). Una instancia así no comparte historia con el framework y el paso 3 falla con `refusing to
merge unrelated histories`. Se reconecta **una sola vez**, declarando como ya fusionado el commit
del framework del que se copió:

1. Trae el framework: `git remote add framework <URL>` y `git fetch framework --tags`.
2. Busca ese commit. Tiene que ser el **exacto**, no la release más cercana: si copiaste `main`
   entre dos releases y usas el tag anterior como base, todo lo que se añadió después cuenta como
   código tuyo y el merge siguiente sale con decenas de conflictos. El primer commit de la
   instancia (la copia tal cual) se compara con cada commit del framework, por las rutas del
   núcleo:

   ```bash
   ROOT=$(git rev-list --max-parents=0 HEAD)
   for c in $(git rev-list --first-parent framework/main); do
       n=$(git diff --numstat "$c" "$ROOT" -- backend frontend/src/lib frontend/src/app/api \
           docker-compose.yml docker-compose.prod.yml | wc -l)
       echo "$n $c"
       [ "$n" -eq 0 ] && break
   done | sort -n | head -1     # «0 <sha>»: la base exacta
   ```

   Si el mínimo no es 0, el primer commit ya traía cambios tuyos en el núcleo: usa el de menor
   número y revisa a mano los archivos que difieren (`git diff --stat <sha> $ROOT`).
3. En una rama, reconecta sin tocar ni un archivo (`-s ours` conserva tu árbol entero y solo
   registra la base como antecesora):

   ```bash
   git checkout -b chore/reconectar-framework
   git merge --allow-unrelated-histories -s ours -m "chore: reconectar con el framework (<sha>)" <sha>
   git diff --quiet HEAD~1 HEAD && echo "árbol intacto"
   ```

4. Sigue el procedimiento normal desde el paso 3 (`git merge vX.Y.Z`). El merge trae
   `FRAMEWORK_VERSION`, que a partir de ahí dice la release de la instancia.

Al hacer push, el repositorio de la instancia recibe el historial del framework: es lo que
permite los merges siguientes.

### Imágenes y plugins de una instancia ya desplegada

El merge cambia etiquetas de imagen y versiones fijadas, pero no lo que ya corre: el despliegue del
CD solo hace `pull` del frontend y `setup.sh` solo instala plugins en el primer arranque. Cuando el
CHANGELOG suba una imagen o un plugin (p. ej. los parches de seguridad de octubre de 2026), en el
servidor, tras desplegar:

```bash
# El frontend ya lo trae el CD; aquí, el resto de imágenes. Las de registro se bajan; las
# propias (WordPress con PhpRedis y backup, `pull_policy: build`) se reconstruyen sobre su base.
docker compose -f docker-compose.prod.yml --env-file .env.prod pull caddy db redis
docker compose -f docker-compose.prod.yml --env-file .env.prod build --pull wordpress wpcli wp-cron backup
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d

# Plugins: como root (ver el aviso de abajo) y devolviendo la propiedad a www-data.
WPROOT="docker compose -f docker-compose.prod.yml --env-file .env.prod --profile cli run --rm --no-deps -T --user 0"
$WPROOT --entrypoint sh wpcli -c 'tar czf - -C /var/www/html/wp-content/plugins woocommerce wp-graphql' \
    > plugins-antes.tar.gz                                    # respaldo de las carpetas
$WPROOT --entrypoint wp wpcli --allow-root plugin update woocommerce --version=<fijada>
$WPROOT --entrypoint wp wpcli --allow-root plugin update wp-graphql --version=<fijada>
$WPROOT --entrypoint sh wpcli -c 'chown -R 33:33 /var/www/html/wp-content/plugins/woocommerce /var/www/html/wp-content/plugins/wp-graphql'
docker exec hwe_wp_cron wp --allow-root wc update
docker compose -f docker-compose.prod.yml --env-file .env.prod restart wordpress wp-cron
```

**No actualices plugins con `docker exec hwe_wp_cron wp plugin update` ni con `wpcli` sin `--user 0`.**
Los dos corren como `33:33` y `wp-content/plugins` es de root: WordPress vacía la carpeta del plugin,
no puede borrarla ni poner la versión nueva («Could not remove the old plugin») y el plugin
desaparece; con WooCommerce, la tienda se cae. Si te pasa, restaura en el acto:
`$WPROOT --entrypoint sh wpcli -c 'cd /var/www/html/wp-content/plugins && rm -rf woocommerce wp-graphql && tar xzf - && chown -R 33:33 woocommerce wp-graphql' < plugins-antes.tar.gz`
y reinicia `wordpress` y `wp-cron` (OPcache no revalida los ficheros).

Las versiones fijadas son las de `backend/scripts/setup.sh`. Comprueba el resultado con
`docker exec hwe_wordpress php -r 'echo PHP_VERSION;'` y la tabla de `docs/COMPATIBILITY.md`.

Los comandos de arriba usan los nombres de contenedor por defecto. Si la instancia define
`HWE_CONTAINER_PREFIX` (varias pilas en la misma máquina, `docs/CREATE_INSTANCE.md` §2), los
contenedores son `<prefijo>_wp_cron`, `<prefijo>_wordpress`… y los puertos de base de datos y
Redis son `DB_PORT` y `REDIS_PORT`.

**El core de WordPress no se actualiza con `pull`.** Vive en el volumen `wordpress_core` y el
entrypoint de la imagen solo copia el core si falta `/var/www/html/index.php`: subir la etiqueta
de la imagen no cambia lo que sirve el sitio. Tras reconstruir la imagen, actualízalo a la versión
de la imagen y reinicia (OPcache usa `validate_timestamps=0`):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
    run --rm wpcli /scripts/update-core.sh            # estado + checksums
docker compose -f docker-compose.prod.yml --env-file .env.prod \
    run --rm wpcli /scripts/update-core.sh --apply <versión>   # p. ej. 7.2
docker compose -f docker-compose.prod.yml --env-file .env.prod restart wordpress
```

Haz copia de seguridad antes (`docs/RUNBOOK.md` §1). El script aborta si no encuentra el core y
avisa si los checksums no cuadran.

## 3.2 v2.1 → v2.2 (nota de actualización)

La v2.2 no tiene cambios incompatibles: una instancia actualizada sin tocar nada conserva el
comportamiento y las URL de la v2.1. Lo nuevo es opcional y se configura con **datos**:

- **Contrato de instancia 2.2.0.** Añade el filtro `hwe_loyalty_max_redeemable`
  (`( int $max, array $context ): int`, solo puede endurecer) y el ajuste público
  `loyalty.max_redeem_percent` (0–100; `0` sin tope). Si tu instancia enganchaba el canje por
  otra vía, ahora puede declararlo en `wp hwe setup` o desde el Control Center.
- **Rutas públicas (`InstanceRegistry.publicPaths`).** Opcional: declara ruta interna → tramo
  público (`"/products": "/productos"`) y el núcleo traduce enlaces, canónicas, sitemap,
  JSON-LD, `llms.txt`, correos y robots, reescribe la URL pública a la vista interna y responde
  308 de la interna a la pública. Sin el campo, nada cambia. Ver `docs/CREATE_INSTANCE.md` §7.
- **Zona horaria (`InstanceRegistry.timeZone`).** Opcional (cadena IANA o mapa por idioma) para
  formatear fechas en la zona de la tienda; sin él siguen `Europe/Madrid`/`America/New_York`.
- **Instancia de un solo idioma.** Se puede editar **solo** `locales` en
  `frontend/src/i18n/routing.ts` y borrar `messages/en.json`: el núcleo ya no lo importa.
- **Varias pilas Docker.** `HWE_CONTAINER_PREFIX` (defecto `hwe`), `DB_PORT` (3307) y
  `REDIS_PORT` (6379); `COMPOSE_PROJECT_NAME` distinto por pila. `verify-*.sh` resuelve el
  contenedor por servicio y aborta si es de otro proyecto de Compose.
- **CI en una instancia.** Declara la variable de repositorio `HWE_INSTANCE=true` para que los
  jobs `anti-instance` y `contract` (que persiguen tus tokens o pisan tu `registry.ts`) se
  salten sin editar `.github/**`, y para que el job `e2e` ejecute solo tus specs de
  `frontend/tests/e2e/instance/` en vez de los del *starter* (ver
  `docs/CREATE_INSTANCE.md`, «CI de la instancia»).

`HWE_CORE_CONTRACT_VERSION` pasa a `2.2.0`; compárala si tu código depende de un hook nuevo.

## 3.3 v2.2 → v2.3 (nota de actualización)

Sin cambios incompatibles de contrato; revisa estos puntos de comportamiento:

- **Sitemap de la instancia (`InstanceRegistry.sitemap`).** Opcional: declara `pages` (páginas
  propias que se añaden al segmento `paginas` en todos los idiomas, respetando `publicPaths`) y
  `exclude` (rutas internas exactas o un prefijo con `/*`, también aplicado a `llms.txt`) sin
  editar `app/_sitemap/entries.ts`. Sin el campo, la salida es la anterior. Contrato `2.3.0`.
- **Fichas ocultas fuera del sitemap y catálogo completo.** Las fichas con visibilidad `HIDDEN`
  de WooCommerce (y su landing de producto) dejan de anunciarse, y el segmento `catalogo`
  recorre **todo** el catálogo por cursor en vez de solo las 100 primeras fichas. Si tu tienda
  tenía fichas ocultas anunciadas, desaparecen del sitemap; si tiene más de 100 publicadas,
  ahora salen todas. El resto de segmentos y `llms.txt` no cambian.
- **El país base de WooCommerce sigue a `ecommerce.country`.** Al guardar el Control Center se
  alinea la opción nativa `woocommerce_default_country` con el país configurado (si el país ya
  coincide no se toca, para conservar la provincia). Si habías cambiado el país de WooCommerce a
  mano y el panel guarda otro, el siguiente guardado lo sobrescribe: revisa
  `ecommerce.country` antes de guardar.
- **Sin identidad de contacto por defecto.** `social.twitter`, `legal.email` y `legal.company`
  dejaron de traer valores de la plantilla. Si tu tienda usaba esos valores sin rellenarlos, ahora
  salen vacíos: rellénalos en **Marca** (Twitter) y **Legal** (email y razón social) del Control
  Center. El nombre de marca por defecto no cambia.

`HWE_CORE_CONTRACT_VERSION` pasa a `2.3.0`; compárala si tu código depende de un hook nuevo.

## 3.4 Correcciones de seguridad (auditoría posterior a v2.3)

Correcciones de seguridad que cambian comportamiento. Revisa cada punto si tu instancia lo toca:

- **Seguridad: la pasarela de pruebas `noop` deja de existir en producción (acción requerida).**
  - **Qué cambia:** con `NODE_ENV=production`, `noop` no se activa ni atiende webhooks (404),
    aunque `PAYMENT_PROVIDER=noop` o el Control Center la indiquen. El guard de arranque aborta si
    `PAYMENT_PROVIDER=noop` o si `NOOP_INTEGRITY_SECRET` es el literal público
    `noop-sandbox-secret` (o demasiado corto). `.env.prod.example` y `docker-compose.prod.yml` ya
    no traen `noop` por defecto: sin pasarela decidida, el cobro responde **503** y su webhook
    **404**.
  - **A quién afecta:** a cualquier despliegue de producción que dependiera del `noop` por defecto
    o de la plantilla de producción; y a quien ejecute el e2e opcional `E2E_FULL=1` (usa `noop`)
    contra un servidor con `next start`.
  - **Qué hacer:** elige una pasarela real (`wompi`, `avalpay`, …) en Control Center → Pagos o con
    `PAYMENT_PROVIDER`, y deja `NOOP_INTEGRITY_SECRET` vacío en producción. Para el e2e de compra
    (`E2E_FULL=1`) usa una pila en desarrollo (`npm run dev`, donde `noop` sigue disponible) o una
    pasarela de sandbox real. Los tests e2e del CI no se ven afectados: no fijan
    `PAYMENT_PROVIDER` y no ejecutan la compra con `noop`.

- **Seguridad: el rate-limit de WordPress clasifica por ruta y las formas REST/GraphQL sin enlaces permanentes ahora gastan presupuesto.**
  - **Qué cambia:** `rate-limit.php` deja de clasificar por subcadena del `REQUEST_URI` y usa la ruta parseada. Todo POST a `/wp-login.php` (incluida `?action=lostpassword`) o a la ruta de `HWE_LOGIN_SLUG` gasta **siempre** el cubo de login (5 intentos/5 min por IP), lleve la query que lleve. Además, las peticiones que WordPress despacha como REST mediante `?rest_route=` (instalaciones con enlaces permanentes planos) y las de `/wp-json` sin barra final ahora consumen el presupuesto REST de 120/min por IP, y las de `?graphql` el de GraphQL de 60/min; antes `?rest_route=` no se contaba en absoluto.
  - **A quién afecta:** instalaciones con enlaces permanentes planos, integraciones o proxies propios que llamen a la REST API con `?rest_route=` sin el secreto interno del BFF, y cualquier script que haga más de 120 peticiones REST por minuto desde una misma IP sin ese secreto. El login del panel no cambia de límite (5/5 min) ni de comportamiento legítimo.
  - **Qué hacer:** no hay migración ni variable nueva. Si una integración propia supera esos presupuestos, enrútala por el BFF/`wpFetch` (que envía `X-HWE-Internal-Secret` y está exenta), activa enlaces permanentes bonitos, o mantén el volumen por debajo del límite documentado. Para diagnosticar un 429, revisa el evento `[HWE Rate-Limit]` en el log de WordPress y el `Retry-After` de la respuesta.

- **Tope de cuerpo en `/api/*` (413) — revisa rutas de subida propias**

  **Qué cambia.** El BFF aplica ahora un tope de bytes a todo cuerpo que lee: **64 KiB** para
  los JSON de escritura y **256 KiB** para los webhooks firmados. Al superarlo responde **413**
  y deja de leer. Además, el `Caddyfile` incorpora un bloque `handle /api/*` con
  `request_body max_size 1MB`, separado de los 130 MB que siguen disponibles para las subidas
  de la medioteca (`/wp-admin/*`, `/wp-json/*`).

  **A quién afecta.** A ninguna ruta del framework: no hay endpoints de `/api/*` que envíen
  cuerpos de ese tamaño. Afecta solo si **tu instancia** añadió bajo `/api/*` una ruta que
  recibe ficheros o JSON de más de 1 MB (por ejemplo, una subida propia): Caddy la cortará
  antes de llegar a Next.js.

  **Qué hacer.** Si tienes una ruta así, no la cuelgues de `/api/*` o sube el `max_size` de ese
  `handle` en tu `Caddyfile`; si hospedas sin Caddy, el tope de la aplicación sigue siendo
  64 KiB/256 KiB salvo que esa ruta use explícitamente un lector con otro límite
  (`frontend/src/lib/api/body.ts`). No hay variables de entorno nuevas ni migración de datos.

- **Los códigos de recuperación de 2FA anteriores dejan de valer.** El formato nuevo usa 128
  bits y guarda solo un HMAC-SHA-256 con una pimienta derivada de la clave de servidor
  (`HWE_2FA_KEY`, fuera de la base). Al actualizar, una migración idempotente
  (`hwe_2fa_recovery_v2_migrated`) borra `hwe_2fa_recovery` de todos los usuarios y no acepta el
  formato antiguo de 40 bits. **A quién afecta:** cuentas con 2FA activo que aún tuvieran códigos
  de recuperación sin usar. **Qué hacer:** cada usuario debe **regenerar** sus códigos
  (desactivar y volver a activar el 2FA, o rehacer el alta) antes de necesitarlos; el código TOTP
  de la app de autenticación sigue funcionando. No hay que migrar datos a mano ni cambiar
  variables. Si faltan `HWE_2FA_KEY`, `AUTH_KEY` y `GRAPHQL_JWT_AUTH_SECRET_KEY`, activar 2FA
  responde 500 y la verificación de recuperación falla cerrada: define una clave de servidor
  antes de desplegar.

- **Post destacado: ahora exige `edit_others_posts`**

  **Qué cambia.** La pantalla `Entradas → Post Destacado` y su guardado (opción
  `hwe_featured_post_id`, la portada de `/blog`) ya no se autorizan con `edit_posts`: exigen
  `edit_others_posts`. El nonce se mantiene y, además, el id se valida al escribir (solo un post
  `post` publicado; `0` limpia la selección). Un id inválido no se guarda y se avisa.

  **A quién afecta.** Instalaciones cuyo blog usaba los roles **Colaborador** o **Autor** para
  elegir el destacado: esos usuarios dejan de ver la pantalla y de poder cambiarlo. Editor y
  Administrador no cambian (tienen `edit_others_posts`).

  **Qué hacer.** Si quieres que otro rol siga curando el destacado, concédele una capacidad
  propia y devuélvela desde el código de la instancia (nunca vuelvas a `edit_posts`, que reabre el
  hueco):

  ```php
  add_filter( 'hwe_featured_post_capability', static function (): string {
      return 'curate_featured_post';
  } );
  ```

  y asigna `curate_featured_post` al rol que corresponda. Un valor vacío o que no sea texto se
  ignora (se exige `edit_others_posts` y se registra el descarte).

## 3.5 Correcciones de auditoría (2FA e infraestructura)

Tres fallos observados en una instalación nueva y en producción. No cambian rutas ni contratos:

- **La migración de códigos de recuperación 2FA ya no toca la base antes de instalar WordPress.**
  `migrateRecoveryCodesV2()` (enganchada en `init`) sale sin hacer nada si `wp_installing()` es
  verdadero o `is_blog_installed()` es falso. En una instalación nueva, `setup.sh` (WP-CLI) cargaba
  los mu-plugins antes de existir `wp_options`/`wp_usermeta` y el log recogía errores de «tabla
  inexistente». No hay acción: la migración se ejecuta una vez en la primera carga ya instalada y
  sigue siendo idempotente.

- **`HWE_LOGIN_SLUG=` vacío ya no secuestra la raíz `/` en Caddy.** Caddy solo aplica
  `{$HWE_LOGIN_SLUG:wp-login.php}` si la variable **no existe**; con el valor vacío el `handle`
  quedaba en `/` y la portada redirigía a `/wp-admin/`. El compose de producción pasa ahora
  `${HWE_LOGIN_SLUG:-wp-login.php}` a Caddy, así que vacío se comporta como «sin mover» (login en
  `/wp-login.php`). WordPress sigue recibiendo el valor vacío y no mueve nada. **Si despliegas
  Caddy fuera de este compose**, no definas la variable o define `HWE_LOGIN_SLUG=wp-login.php`
  cuando no quieras mover el login. No hay migración de datos.

- **El contenedor `backup` de producción arranca con una imagen que ya trae sus dependencias.**
  El servicio usaba `alpine:3.23` y ejecutaba `apk add mariadb-client jq` en cada arranque, pero
  solo está conectado a la red interna `data` (sin Internet): la instalación fallaba y el
  contenedor reiniciaba en bucle sin hacer ninguna copia. Ahora se construye desde
  `backend/docker/backup/Dockerfile` con `mariadb-client` y `jq` ya instalados
  (`pull_policy: build`, imagen local `hwe-backup:prod`); el `apk add` del entrypoint queda solo
  como respaldo y, si aun así faltan binarios, sale con un error claro. **Qué hacer:** ejecuta
  `docker compose -f docker-compose.prod.yml build backup` (o deja que `up -d` la construya) y
  recrea el servicio. La red, los volúmenes, las capacidades y los límites no cambian.

## 3.6 Contrato `2.4.0` (nota de actualización)

Sin cambios incompatibles de contrato. Las novedades son opcionales; al final se listan los cambios de
comportamiento que sí se notan sin declarar nada.

- **Ventana de la cookie de referido (`InstanceRegistry.referralCookieDays`).** Opcional: días que dura
  `hwe_ref`, entero de 1 a 365. Sin el campo, 30.

- **Libreta de direcciones con `id`.** `GET /api/store/addresses` añade `id` a cada dirección y `PUT` y
  `DELETE` aceptan `{ id }`. `{ index }` sigue funcionando; tu vista debería pasarse a `id`. **No hay
  migración de datos:** las direcciones guardadas reciben un identificador derivado al leerlas, que se
  graba en la siguiente escritura de la libreta. La API de lectura no cambia de forma.

- **Esquema de color (`design.color_scheme`).** Campo nuevo, `system` por defecto: sin tocarlo, nada
  cambia. El layout heredado ya lo aplica, pero `app/[locale]/**` es tuyo y una actualización no toca el
  tuyo: para usarlo, adopta `resolveColorScheme`, `colorSchemeHtmlProps` y `ColorSchemeHead`
  (`docs/FRONTEND_CONNECT.md`, «Esquema de color»). Sin tema oscuro, siembra `light` y declara
  `colorSchemeFallback: "light"` en el registro. No hace falta tocar `globals.css`.

- **Tipos.** `legal.city`, `legal.region`, `legal.postal_code` y `design.color_scheme` son opcionales en
  `SiteConfig`: tus fixtures tipados siguen compilando, y al leerlos cuenta con `undefined`. En cambio,
  `LoyaltyReferral.id` es obligatorio, porque la API siempre lo publica: un fixture tipado de
  `LoyaltyReferralPage` debe añadirlo.

**Cambios de comportamiento visibles sin declarar nada:**

- **Fuente de los titulares de correo.** Con `design.typography.font_heading` vacío (el valor por defecto),
  los titulares pasan de Georgia a la pila del cuerpo. Con una fuente con nombre, nada cambia: la reserva
  sigue siendo serif. Si tus titulares son sans-serif, esa reserva es lo que verá casi todo cliente de
  correo; elige otra con el filtro `hwe_email_heading_font_fallback` (`docs/PLUGIN_DEVELOPMENT.md`).
- **Reserva de `--font-sans` y `--font-heading`.** Pasa de `system-ui` a `var(--font-inter, system-ui)`. Si
  el nombre del panel no tiene `@font-face` y tu layout carga Inter con `next/font` bajo `--font-inter`, el
  sitio pasa de la fuente del sistema a Inter. Sin esa variable, el resultado es el de antes.
- **`app/error.tsx` y `app/not-found.tsx`.** Se rediseñan con estilos en línea y texto en el idioma por
  defecto del sitio. El 404 deja de estar en inglés y el error deja de enseñar `error.message`, que pasa a
  ser solo la referencia `digest`. **Si tu instancia los tradujo, el merge dará conflicto:** toma la versión
  del framework y, si tu idioma por defecto no es `es` ni `en`, añádelo en `app/last-resort.ts`.

`HWE_CORE_CONTRACT_VERSION` pasa a `2.4.0`; compárala si tu código depende de algo nuevo.

## 3.7 Modo oscuro con `design.color_scheme: system` (nota de actualización)

Sin cambios de contrato. **Cambio observable para quien visita con el dispositivo en oscuro** o usa el
selector de tema; en claro nada cambia:

- **Antes:** `ThemeTokens` tapaba a `.dark`: el lienzo seguía claro, y `.dark .prose` pintaba texto claro
  encima.
- **Ahora:** el tema oscuro funciona de punta a punta. El `background`, `foreground` y `surface` del panel
  solo se aplican sin `.dark`; con él mandan los valores oscuros de `globals.css`. Los colores de marca
  valen en los dos modos.
- **Si tu tienda no tiene tema oscuro: fija `light`.** Siembra `design.color_scheme: "light"` y declara
  `colorSchemeFallback: "light"` en el registro (§3.6). Con `system`, tus visitantes en oscuro verán ahora
  el lienzo oscuro, y lo que no lleve variantes `dark:` puede dejar de leerse bien.
- **`globals.css` (zona gris).** El bloque `.dark` gana `--color-surface`, `--color-gray-500` y
  `color-scheme: dark`, y desaparece la rama `@media (prefers-color-scheme: dark)`. Si tienes el archivo
  modificado, trae esos cambios a mano; sin ellos, el lienzo y el texto ya funcionan, pero no la superficie
  ni los controles nativos.
- **Sin `.dark` por script bloqueado.** Con `localStorage` bloqueado, el script ya aplica la preferencia del
  sistema. Sin JavaScript, el sitio se ve siempre en claro.

## 3.8 Contrato `2.5.0` (nota de actualización)

Sin cambios incompatibles de contrato. Todo es opcional salvo lo que se lista al final.

- **Comprueba el merge con el script nuevo.** `node tools/upgrade-check.mjs v2.5.0` (léelo del tag con
  `git show v2.5.0:tools/upgrade-check.mjs` si aún no está en tu árbol). Declara tus rutas propias que
  no sean de las carpetas de instancia (scripts de operación, una config sembrada con otro nombre) en
  `tools/boundaries.local.json` (§1). Si tu instancia escribió su propio script de comprobación, ya
  puedes retirarlo.
- **Rutas BFF propias en `app/api/instance/**`** con `instanceRoute` (`docs/FRONTEND_CONNECT.md` §A.2):
  webhooks firmados en `webhooks/<nombre>`, rutas públicas de máquina sin sesión en `public/<nombre>`.
  Si colgabas rutas de `app/[locale]/`, muévelas: allí next-intl las reescribe y el proxy no les aplica
  la barrera de Origin.
- **Tipos generados del grupo `instance`:** `wp hwe contract instance-types >
  frontend/src/instance/config.generated.d.ts`. No declares el mismo campo también a mano en
  `config.d.ts`.
- **Capa de datos del cliente** (`lib/client/cart.tsx`, `auth.ts`, `checkout.ts`, `bff-error.ts`): úsala
  en tus vistas en vez de escribir `fetch` contra el BFF.
- **Comprobación de la pila:** `node tools/doctor.mjs` tras actualizar (§3, paso 6).

**Cambios visibles sin declarar nada:**

- **El starter cambia** en `components/cart/cart-context.tsx`, `components/auth/*-form.tsx`,
  `components/account/logout-button.tsx` y `components/checkout/checkout-form.tsx`: ahora usan la capa
  de `lib/client`, con la misma API. Si tu instancia los modificó, el merge dará conflicto en ellos: gana
  lo tuyo (ruta de instancia), y adopta la capa nueva cuando quieras.
- **`frontend/eslint.config.mjs` lee `../tools/boundaries.mjs`.** `npm run lint` necesita la carpeta
  `tools/` del repositorio (la trae el merge). La imagen Docker del frontend no ejecuta ESLint.
- **`generate-secrets.sh` escribe `HWE_REVALIDATION_SECRET` también en `frontend/.env.local`**, con el
  valor de la raíz. Si los tuyos ya coincidían, nada cambia; si el del frontend era el placeholder, el
  BFF en modo híbrido empieza a hablar con WordPress.
- **Una ruta bajo `/api/instance/public/<nombre>` o `/api/instance/webhooks/<nombre>`** queda fuera de
  la barrera de Origin del proxy. Los tests de `signed-routes.test.ts` exigen firma a las segundas y
  prohíben la sesión a las primeras.

`HWE_CORE_CONTRACT_VERSION` pasa a `2.5.0`; compárala si tu código depende de algo nuevo.

## 3.9 Contrato `2.6.0` (nota de actualización)

Sin cambios incompatibles de contrato. Comprueba el merge con `node tools/upgrade-check.mjs v2.6.0`.
El `upgrade-check` de la 2.5.0 juzga con tu frontera vieja: si avisa de deriva en
`frontend/tests/e2e/*.spec.ts`, es la reclasificación de esta release (zona gris) y se va al
fusionar. Desde la 2.6.0 el script usa la frontera de la release que entra.

- **Retira tu parche de esquema de la medioteca**, si escribiste uno: el mu-plugin del núcleo
  `hwe-media-scheme.php` devuelve al esquema `http` de `siteurl`/`home` las URL de adjuntos que pide
  el BFF. Después, `node tools/doctor.mjs`: el check 8 pasa cada imagen por `/_next/image`.
- **Tipos de campo propios:** decláralos con `hwe_contract_field_schema`
  (`docs/PLUGIN_DEVELOPMENT.md` §0) y regenera `config.generated.d.ts`; sin declararlos siguen
  saliendo `unknown`.
- **Capa de datos del cliente:** `BffError.body`, `useCartStore().failure`/`readError`, las
  mutaciones del carrito devuelven `Promise<boolean>`, `<CartStoreProvider afterAdd>`,
  `run(acción, { silent: true })`, `authApi.verifyTwoFactor(token, { recoveryCode })` y
  `authApi.logout()` → `boolean`. Todo es aditivo.
- **Si editaste tests del núcleo por la redacción de tus catálogos** (`lib/memberships/*`,
  `lib/loyalty/describe`, `lib/analytics/services`, `api/memberships/history`, `app/_llms/build`),
  vuelve a la versión del framework: con `HWE_INSTANCE=true` esas aserciones se omiten.

**Cambios visibles sin declarar nada:**

- **Tipos:** las mutaciones de `useCartStore()` pasan de `Promise<void>` a `Promise<boolean>`. Una
  llamada que ignora el resultado no cambia; una variable anotada a mano como `Promise<void>` deja de
  compilar (anótala `Promise<boolean>` o quita la anotación).
- **`cartApi` lanza `BffError`** (subclase de `Error`, mismo `message`) en vez de `Error`.
- **`frontend/tests/e2e/*.spec.ts` pasan a zona gris** (§1): adaptar un spec del starter a tu
  rediseño ya no sale como deriva; si el merge choca, decide a mano.
- **`contract/config.schema.json`:** `image`, `file`, `pairs` y `product_multiselect` salen con
  `type: string`. **`contract/bff.openapi.json`** añade `x-hwe-public` y `x-hwe-rate-limit`, y lista
  `OPTIONS`.
- **`signed-routes.test.ts` analiza el AST:** un webhook que solo citaba el verificador en un
  comentario ahora falla (bien); uno que verifica con un envoltorio propio, local o importado, ahora
  pasa.

`HWE_CORE_CONTRACT_VERSION` pasa a `2.6.0`.

## 3.10 Contrato `2.7.0` (nota de actualización)

Sin cambios incompatibles. `HWE_CORE_CONTRACT_VERSION` pasa a `2.7.0` por el filtro nuevo
`hwe_native_registration` y porque `panel` acepta claves de pestaña. Lo que cambia en el panel de
WordPress de cada instancia:

- **El registro nativo de WordPress queda cerrado** (`mu-plugins/hwe-native-registration.php`): el
  login del panel deja de ofrecer «Registrarse», `?action=register` vuelve al login con
  `registration=disabled` y `register_new_user()` solo prospera dentro de una petición GraphQL.
  `users_can_register` no cambia y el alta por el BFF (`/api/auth/register` → `registerUser`) sigue
  igual. Si tu instancia usa el formulario nativo a propósito, ábrelo con
  `add_filter( 'hwe_native_registration', '__return_true' );` en `mu-plugins/instance/`.
  `verify-security.sh` lo comprueba (sección 5; pásale `HWE_LOGIN_SLUG` si usas el slug).
- **El login del panel lleva tu marca** (`hwe-admin-branding`): `brand.name` o `brand.logo` y
  `design.colors` del Control Center, con «Con HWE Orbit» pequeño al pie. Sin logo y con el nombre de
  serie (`HWE-Orbit`), sigue el login de Orbit. Para el login de WordPress sin marca, apágalo con
  `add_filter( 'hwe_admin_branding', '__return_false' );` (también quita el esquema de color «HWE
  Orbit»).
- **El Control Center se reorganiza por tareas** (`PanelMap` / `PanelLayout` en
  `mu-plugins/hwe-control-center/`): una navegación lateral en tres capas (Negocio, Marca y
  visibilidad, Puesta en marcha) sustituye a las pestañas por clave del esquema. **No cambia ningún
  dato:** rutas, `name` de los inputs, `/wp-json/hwe/v1/config` y `contract/` quedan igual. Los campos
  que tu instancia añada con `hwe_control_center_schema` salen en la pestaña «Instancia»; los de un
  módulo, en la de su módulo; cualquier campo que el mapa no nombre cae en «Otros ajustes» de la
  pestaña de su clave raíz. El atributo `panel` de un campo sigue funcionando, pero `tab` ahora es una
  clave de pestaña (`store`, `payments`, `shipping`, `support`, `brand`, `search`, `site`, `email`,
  `marketing`, `services`, `backups`…) o una clave raíz del esquema (se resuelve a su pestaña por
  defecto: `geo` → «Buscadores e IA»). El panel toma el color de marca y el logo de la instancia
  (`design.colors.brand`, `brand.logo`, `brand.name`); sin marca propia usa la reserva de Orbit, y
  `hwe_admin_branding` a `false` lo devuelve al acento de wp-admin. Si tu instancia sobrescribía
  `assets/admin.css` o dependía de sus clases (`hwe-tab-btn`, `hwe-panel-header`…), revísalo: el
  marcado cambió.
- **Membresías:** el CPT de niveles deja de declarar `edit_post`/`read_post`/`delete_post` con
  `hwe_memberships_manage`/`hwe_memberships_view`. Desaparecen los avisos de `map_meta_cap` y el
  administrador vuelve a pasar `current_user_can( 'hwe_memberships_manage' )`. Sin acción salvo que tu
  código lea `get_post_type_object( 'hwe_membership_level' )->cap->edit_post`, `->read_post` o `->delete_post`: ahora
  valen `edit_post`/`read_post`/`delete_post` (meta capacidades del core) y hay que comprobarlas con el ID del
  nivel.

## 3.11 Próxima versión, sin publicar (nota de actualización)

Sin cambios incompatibles ni de contrato (`contract/`, `/wp-json/hwe/v1/config`, `name` de los inputs y
guardado quedan igual). Lo observable en el panel de cada instancia:

- **El Control Center se pliega.** Las secciones y los subgrupos son `<details>`; hay un botón «Abrir todo» /
  «Colapsar todo» bajo «Guardar configuración» y las cabeceras de los bloques cerrados resumen su estado. Si tu
  instancia sobrescribe `assets/admin.css` o `admin.js`, o ajusta el marcado de `AdminFormWalker` (el título de un
  subgrupo pasó de `<div class="hwe-subgroup">` + `<h4>` a `<details class="hwe-subgroup">` con el `<h4>` dentro de su
  `<summary>`; la cabecera de una sección, de `<header>` a `<summary class="hwe-section__head">`), revísalo.
- **Conmutador de idioma.** Con idiomas secundarios en `i18n.locales`, cada pestaña con textos traducibles ofrece
  «ES | EN»; en un idioma secundario se ven solo esos textos (con el original como referencia) y los demás ajustes
  se esconden hasta volver al idioma por defecto. Los campos de la instancia con `'translatable' => true` lo
  usan sin cambios. Una variante declarada a mano (`<campo>_en`) también se reconoce. Sin segundo idioma no hay
  conmutador.
- **Landings.** Una landing a la vez con selector, bloques plegables en orden de página, controles que se
  esconden según la disposición, el interruptor «Mostrar» y la fuente de los productos, y secciones y preguntas
  como huecos con «Añadir». Los valores ya guardados no se tocan: lo que se esconde sigue en el formulario y se
  guarda igual.
- **Atributos de presentación para módulos e instancias** (solo admin, sin efecto en la API; ver el docblock de
  `Schema.php`): en un campo, `show_if`; en un grupo, `summary`, `master`, `blocks`, `switcher` y `slots.keys`.
  Son opcionales: un esquema sin ellos se pinta como antes (plegable y en el mismo orden).

## 3.12 WordPress con PhpRedis, sin publicar (nota de actualización)

Sin cambios de contrato. `wordpress`, `wpcli` y `wp-cron` dejan la imagen oficial por una propia con la
extensión PhpRedis (`hwe-wordpress:<dev|prod>` y `hwe-wp-cli:<dev|prod>`, `pull_policy: build`), y Redis
Object Cache la usa en vez de Predis (`docs/DEPLOYMENT.md`, «Cliente: PhpRedis»). Tras el merge, en cada
entorno:

```bash
# 1. Construir las dos imágenes (necesita Internet: pecl.php.net y, la de CLI, Alpine).
docker compose -f docker-compose.prod.yml --env-file .env.prod build --pull wordpress wpcli wp-cron
# 2. Recrear los contenedores que cargan WordPress (`wpcli` es bajo demanda: no hay nada que recrear).
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d wordpress wp-cron
# 3. Comprobar el cliente.
docker exec <prefijo>_wp_cron wp --allow-root redis status | grep -i client   # → PhpRedis (v6.3.0)
```

- **La caché no hay que vaciarla.** Las claves (`hwe-wp:*`) y los valores son los mismos con los dos
  clientes: el prefijo y la serialización los pone el plugin. Un `wp cache flush` es seguro (solo borra
  `hwe-wp:*`) y opcional.
- **Si la imagen no se reconstruye,** el sitio sigue funcionando con Predis: no se define `WP_REDIS_CLIENT`
  a propósito (forzarlo sería un fatal sin la extensión).
- **`docker compose pull` ya no actualiza WordPress.** Sus parches llegan con `build --pull` (arriba); el CD
  del framework hace `up -d`, que reconstruye desde la caché de capas sin bajar una base nueva.
- **Un override de la instancia** que fije `image: wordpress:…` en `wordpress`, `wpcli` o `wp-cron`, o un
  servicio propio que cargue WordPress con `WORDPRESS_CONFIG_EXTRA`, debe pasar a estas imágenes (o a una
  derivada con la misma extensión): si no, ese contenedor sigue con Predis.
- **Modo híbrido** (WordPress nativo): sin la extensión en el PHP del sistema, sigue con Predis; con ella
  (`pecl install redis` o el paquete de la distribución), con PhpRedis.

## 3.13 v2.12 → v2.13: Sentry desde el Control Center (nota de actualización)

Campo nuevo `integrations.sentry_dsn` (Servicios y privacidad → Monitorización de errores): con él, Sentry se
activa en el navegador y en el servidor sin reconstruir (`docs/OBSERVABILITY.md` §2.1–2.5).

- **Funciona sin tocar el layout de la instancia.** `app/[locale]/` es de la instancia y no recibe cambios al
  actualizar; por eso el navegador no depende de él: si la página no trae el DSN, lo pide al núcleo con
  `GET /monitoring` (una petición por carga de página, en el camino diferido, después de que la página quede
  inactiva; nunca en el arranque). Sin DSN no se carga el SDK, pero esa petición se hace igual.
- **Opcional, para ahorrar esa petición (con DSN y sin él):** añade el bloque de datos de núcleo en el `<head>` de
  tu layout. Se pinta siempre —con `{"dsn":""}` si no hay DSN—, así el navegador sabe que Sentry está apagado sin
  preguntar:

  ```tsx
  import { SentryRuntimeConfig } from "@/components/ui/sentry-runtime-config";
  // …
  <head>
    {/* … */}
    <SentryRuntimeConfig />
  </head>
  ```

  Si el layout ya lee la config, pásale el valor (`<SentryRuntimeConfig cmsDsn={config.integrations.sentry_dsn} />`)
  para no repetir la lectura (de todos modos está memoizada por petición). El starter ya lo incluye.
- **Despliegues que ya usaban `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN`:** siguen igual; la variable manda sobre el
  panel y admite un Sentry autoalojado (`http`, puerto, prefijo de ruta, clave en cualquier formato). Un valor que no
  tenga forma de DSN se ignora con un aviso en el log (`sentry.env_dsn_invalid`), no en silencio. Cambian dos cosas: las trazas pasan a 0 por defecto (antes 0,1 en producción; vuelve a activarlas con
  `SENTRY_TRACES_SAMPLE_RATE` / `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE`) y el túnel `/monitoring` ya no lo crea
  `withSentryConfig`, sino una ruta de núcleo.
- **Ruta reservada:** `/monitoring` es del núcleo. Una página de la instancia en `/monitoring` (sin prefijo de
  idioma) quedaría tapada; `/en/monitoring` y `/monitoring-…` no se ven afectadas.
- **Privacidad:** no requiere consentimiento de cookies; añade a la política de privacidad el párrafo de
  `docs/OBSERVABILITY.md` §2.4 si activas Sentry.

## 3.14 v2.12.1 y v2.13.2: parches de seguridad de diciembre de 2026 (nota de actualización)

Sin cambios de contrato ni incompatibles. `setup.sh` fija **WooCommerce 11.3.0** (CVE-2026-125801: condición de
carrera al alcance de cualquier cuenta con rol Subscriber o superior, es decir, de cualquier cliente registrado) y
**WPGraphQL 2.27.1** (CVE-2026-109703 y CVE-2026-123707: exposición de datos por GraphQL; `hwe-bff-only` ya la
dejaba fuera del alcance de internet). El merge no cambia los plugins de una instancia ya desplegada: súbelos en
el servidor con el procedimiento de «Imágenes y plugins de una instancia ya desplegada» (§3), con copia de
seguridad antes, y termina con `wp --allow-root wc update` para migrar la base de datos de WooCommerce. Las
dependencias del frontend (`cross-spawn`, `glob`, `minimatch`, `terser`) llegan con la imagen del frontend que
despliega el CD.

## 3.15 v2.13 → v2.14: `/wp-content/*` solo publica estáticos (nota de actualización)

Sin cambios de contrato. Cambian el `Caddyfile` y `caddy/admin.caddy.example` (qué se publica:
`docs/DEPLOYMENT.md`, «Qué publica `/wp-content/*`»). Además corrige que el 404 de los `.php` de `uploads/` **no
se estaba aplicando**. En el servidor, tras desplegar:

```bash
# Si usas el panel en su propio host: tu copia no se actualiza sola (si la personalizaste, fusiona el bloque).
cp caddy/admin.caddy.example caddy/conf.d/admin.caddy

# Recrear, no solo recargar: el Caddyfile se monta como fichero suelto y, al sustituirlo `git pull`,
# el contenedor puede seguir viendo el anterior.
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --force-recreate caddy

# Comprobación
curl -sI https://<dominio>/wp-content/plugins/woocommerce/readme.txt                            # 404
curl -sI https://<dominio>/wp-content/plugins/woocommerce/assets/images/placeholder-attachment.webp  # 200
curl -sI https://<dominio>/wp-content/uploads/woocommerce-placeholder.webp                      # max-age=31536000

# El 404 de uploads no estaba activo: revisa que no haya PHP que no esperas.
docker compose -f docker-compose.prod.yml --env-file .env.prod exec wordpress \
    find /var/www/html/wp-content/uploads -iname '*.php'
```

- Un `index.php` vacío lo crean varios plugins; revisa su contenido y cualquier otro `.php`.
- Lo que antes era público (p. ej. un `debug.log` en la raíz de `wp-content`) dalo por leído: si contenía
  secretos, rótalos.
- **Plugins o temas de la instancia** que pidan desde el navegador ficheros fuera de la lista blanca (`.json`,
  `.wasm`, `.txt`, `.html`…) reciben ahora 404: revisa la consola y la pestaña de red.
- WooCommerce → método de descarga «Solo redirigir»: deja de funcionar; usa «Forzar descargas».

## 3.16 v2.13 → v2.14: contrato `2.8.0`, tiendas por host (nota de actualización)

**Aditivo y apagado por defecto.** Sin `HWE_HOSTS`, nada cambia al actualizar salvo un arreglo:
con `COOKIE_DOMAIN` definida, la renovación del token en el proxy dejaba una segunda cookie de
acceso solo del host y el borrado no alcanzaba la del dominio (ahora usa la misma política que el
BFF). Guía completa: `docs/HOSTS.md`.

Lo nuevo del contrato:

- **Frontend:** `InstanceRegistry.hosts` (listas blancas por clase de host), el árbol
  `app/hwe-scope/[locale]/[scope]/` para las vistas de las tiendas, y `lib/hosts/`
  (`runWithScope`, `configForScope`, `closedPageMetadata`, `structuredDataAllowed`,
  `measurementAllowed`).
- **WordPress:** `hwe_request_scope()`, `hwe_scope_isolated()` y los filtros
  `hwe_request_scope`, `hwe_product_announceable`, `hwe_email_frontend_base`,
  `hwe_email_brand_name`, `hwe_email_logo_url`, `hwe_email_color`, `hwe_email_from_address`,
  `hwe_email_from_name`, `hwe_memberships_discount_applies`,
  `hwe_memberships_free_delivery_allowed`, `hwe_loyalty_event_earns` y
  `hwe_loyalty_product_bonus_allowed` (`docs/PLUGIN_DEVELOPMENT.md` §0). Los pedidos de la REST y
  de los webhooks llevan `hwe_scope` (de solo lectura).
- **Acceso por concesión:** mu-plugin `hwe-access.php` (tabla `{prefix}hwe_access_grants`, que
  se crea al abrir el panel), pantalla Usuarios → Accesos, rutas `hwe/v1/access/<ámbito>` y
  `/api/access`, `runInStore` y medios en `uploads/hwe-restricted/`. Sin requisitos, nada cambia.
- **Despliegue:** `HWE_HOSTS` llega también a WordPress (medios restringidos); `HWE_HOSTS` y `COOKIE_DOMAIN` llegan al frontend; `HEADLESS_EXTRA_ALLOWED_ORIGINS`
  a WordPress; `CADDY_IMAGE`, `CADDY_DNS_TOKEN` y `caddy/certs/` para un comodín;
  `caddy/store.caddy.example` y `caddy/store-closed.caddy.example`.

**Encender** (en este orden): DNS y certificados → sitios en `caddy/conf.d/` → `HWE_HOSTS` (y
`HEADLESS_EXTRA_ALLOWED_ORIGINS`) en `.env.prod` → recrear `frontend`, `wordpress` y `caddy`.
Comprobación: un host que no está en el mapa responde 404 y el principal sigue sirviendo su ISR
(`x-nextjs-cache: HIT` en la segunda petición).

**Sesión compartida (opcional):** `COOKIE_DOMAIN=.<dominio>` comparte solo las cookies de sesión,
que pasan a llamarse `<base>_sh` (por ejemplo `hwe_at_sh`): cada modo tiene su nombre para que dos
variantes nunca convivan con el mismo. Al encenderla, cada sesión anterior (`hwe_at`, solo del host)
se ignora y login, refresh y logout la expiran; el cliente vuelve a iniciar sesión una vez. Las
cookies de carrito, CSRF o consentimiento que una instalación anterior hubiera dejado con dominio
caducan solas. En un host cerrado, todas las cookies llevan el prefijo `__Host-`.

**Qué cambia aunque todo esté apagado** (sin `HWE_HOSTS` ni requisitos de acceso):

- la respuesta REST de un pedido (y la carga de sus webhooks) lleva el campo `hwe_scope` (`""`);
- la carga del webhook de producto lleva `hwe_announce` (`true`); sin mapa, el BFF la ignora;
- la consulta de «más vendidos» añade dos `LEFT JOIN` sobre las metas `_hwe_scope` (sin filas, el
  mismo resultado);
- el panel muestra la caja «Tienda (ámbito)» en los productos y el campo en categorías, etiquetas y
  marcas, la caja «Acceso» en los productos y el campo en las categorías, y la pantalla Usuarios →
  Accesos (las tablas `{prefix}hwe_access_grants` y `{prefix}hwe_access_grant_log`, el historial, se
  crean al abrir el panel);
- `hwe-memberships` consulta la ranura `hwe_memberships_product_visible` en la ficha y los precios
  de socio (sin tiendas ni requisitos, siempre `true`);
- los feeds de productos de WooCommerce excluyen lo que tenga `_hwe_scope` o `_hwe_access` (sin esas
  metas, nada);
- el proxy atiende también `/favicon.ico`, `/manifest.webmanifest`, `/icon` y `/apple-icon`, que pasan
  sin tocar;
- con `COOKIE_DOMAIN` definida, la renovación del token en el proxy ya no deja una segunda cookie de
  acceso solo del host (arreglo).

**Revertir:** vaciar `HWE_HOSTS` y recrear el frontend; quitar los sitios de `conf.d/` y recargar
Caddy. Los pedidos marcados con `_hwe_scope` se quedan en WordPress.

## 3.17 v2.14 → v2.15: plantillas de ruta, rutas retiradas (410) y barra final (nota de actualización)

Aditivo: sin los campos nuevos del registro, las URL, las consultas y las respuestas son las de v2.14.

- **`InstanceRegistry.entityPaths`** (opcional): ruta pública de la ficha y de la categoría con marcadores
  (`docs/FRONTEND_CONNECT.md` §A.4, «Plantillas de ruta por entidad»). Si la declaras, sirve esas rutas con tus
  carpetas de `app/[locale]/`, usa `productHref`/`categoryHref` para la canónica y
  `entityPathsByLocale` para los `hreflang` en tus vistas, añade el tramo a `hosts.store.pages` si usas
  `HWE_HOSTS`, y, si retiras las vistas del starter, redirige `/products/*` y `/categories/*` con `redirects`.
- **`redirects` con `gone: true`** y **`goneResponse`** (opcionales): 410 con `noindex` y página mínima.
- **Barra final:** `next.config.mjs` activa `skipTrailingSlashRedirect` y el proxy responde el mismo 308.
  Si tu instancia tenía su propio `proxy.ts` o `next.config.mjs` (zona gris), conserva los dos cambios
  juntos: sin la rama 0.b del proxy, `/x/` dejaría de redirigir.
- El matcher del proxy deja entrar ciertas rutas con extensión de WordPress; sin regla que case pasan como
  antes. En producción Caddy atiende antes varias de ellas (ver la nota de §A.4).
- Los tests del núcleo que vigilan ficheros del starter se saltan si el fichero no existe: si los habías
  parcheado en tu instancia, vuelve a la versión del núcleo.

## 3.18 v2.14 → v2.15: contrato `2.9.0`, «Únicamente pagos por WhatsApp» (nota de actualización)

Aditivo y apagado por defecto: sin tocar el panel todo funciona como en v2.14.

- **Config:** dos campos públicos nuevos, `payments.whatsapp_only` (`false`) y
  `payments.whatsapp_only_greeting` (`""`). Un frontend que no los conozca sigue con el checkout; uno
  que lea una config antigua (sin los campos) no activa el modo (`isWhatsAppOnly`).
- **BFF:** con el modo encendido, `POST /api/store/checkout` y `POST /api/payments/create` responden
  **409** `{ error, reason: "whatsapp_only" }`. Si tu checkout trata los 409 como «sin tarifa de
  envío», distingue por `reason`.
- **`enabledPaymentChoices`** devuelve `[]` con el modo encendido (antes nunca devolvía una lista
  vacía). Una vista propia que tome el primer medio sin comprobar debe mirar antes `isWhatsAppOnly`.
- **Vistas heredadas (instancia):** el starter añade `components/cart/whatsapp-order-button.tsx`, la
  prop `whatsAppOrder` en `CartView`/`CartDrawer`, la redirección de `/checkout` a `/cart` y los
  mensajes `cart.whatsappOrder`. Si tu carrito es propio, copia el patrón: lee `isWhatsAppOnly(config)`
  en el servidor, pasa `social.whatsapp` y el saludo a la vista y construye el enlace con
  `buildWhatsAppOrder` (`docs/FRONTEND_CONNECT.md` §A.2). Una instancia monolingüe solo necesita las
  claves en su `es.json`.

## 3.19 v2.15 → v2.16: despliegue, restauración y SEO (nota de actualización)

Contrato sin cambios (**2.9.0**). Casi todo es núcleo y llega con el merge; revisa esto:

- **Parches que sobran.** Si tu instancia añadió un mu-plugin que abría `http_request_host_is_external`
  o `http_allowed_safe_ports` para los webhooks, una copia propia del `Caddyfile` para corregir
  `>-Server` o un script propio de post-restauración, retíralos: el núcleo hace lo mismo
  (`headless-config.php`, `Caddyfile`, `scripts/after-restore.sh`).
- **Caddy.** Vuelve a copiar `caddy/admin.caddy.example` (y `store*.caddy.example` si los usas) o
  cambia a mano `header >-Server` por `header -Server`. Lo que tuvieras que añadir al sitio público o
  al panel va en `caddy/site.d/*.caddy` o `caddy/admin.d/*.caddy` (`caddy/README.md`). Recrea el
  contenedor: `docker compose -f docker-compose.prod.yml up -d caddy`.
- **Precalentado.** Las rutas por defecto se reducen a `/`. Si quieres más, define la variable de
  repositorio `WARM_ROUTES` (separadas por espacios).
- **Permisos.** `sudo chown root:33 backups && sudo chmod 2770 backups` y
  `sudo chown -R 33:33 backend/wp-content/uploads`. El contenedor de copias y `setup.sh` abortan si
  no pueden escribir.
- **Plugins en carpetas estables.** Vuelve a ejecutar `docker compose -f docker-compose.prod.yml run
  --rm wpcli`: reinstala JWT, WooGraphQL y los demás zips de GitHub en su carpeta definitiva y borra
  las copias con sufijo aleatorio.
- **Errores de GraphQL = 500.** Una consulta con `errors` ya no responde 200. Si tu código de
  instancia leía `errors` de una respuesta 200, captura `GraphQLClientError` (`kind: "graphql"`).
- **Webhooks.** `setup.sh` crea ahora `product.created` y `product.deleted`; en un sitio ya instalado
  aparecen al volver a ejecutarlo, sin duplicar los que ya tienes. El *ping* de WooCommerce responde 200 y deja de verse
  `invalid_wc_signature` en el log.
- **Tests en modo instancia.** Con `tools/boundaries.local.json` ya no hace falta `HWE_INSTANCE=true`
  para saltarse los tests de textos del starter (`HWE_INSTANCE=false` fuerza el modo framework).

## 3.20 v2.16.1 → v2.16.2: revalidar tras desplegar (nota de actualización)

Contrato sin cambios (**2.9.0**); todo es núcleo y llega con el merge.

- **CD.** `cd.yml` pasa `WARM_ENV_FILE=.env.prod` al calentado: el secreto sale de `.env.prod` del
  servidor. Si tu instancia tiene su propio paso de calentado, añade lo mismo (y `WARM_REVALIDATE=0`
  a la pasada en segundo plano). Hace falta `openssl` en el servidor para firmar.
- **Despliegues a mano.** Lanza `WARM_ENV_FILE=.env.prod sh backend/scripts/warm-cache.sh <URL>`
  tras `up -d` (`docs/DEPLOYMENT.md`).
- **Tags de la instancia.** `POST /api/revalidate` con `{"tag":"*"}` revalida también los de
  `instanceRegistry.revalidationTags`: no hay que declarar nada nuevo.

## 3.21 v2.16.2 → v2.17.0: namespaces de cliente de la instancia (nota de actualización)

Aditivo: sin el campo nuevo, nada cambia.

- **`InstanceRegistry.clientNamespaces`.** Si tu instancia tiene Client Components propios que leen
  namespaces suyos, declara esos namespaces en `src/instance/registry.ts` en vez de editar
  `CLIENT_NAMESPACES` en `lib/i18n/client-messages.ts` (núcleo: el merge lo pisaría). Si ya lo
  editaste, deja el archivo como el del framework y pasa tus entradas al registro.
- `lib/i18n/client-messages.test.ts` acepta la unión y comprueba que cada namespace declarado existe
  en el catálogo de todos tus idiomas (`docs/FRONTEND_CONNECT.md` §A.4).

## 3.22 v2.17.0 → v2.18.0: grupo «Módulos» generado (nota de actualización)

Contrato sin cambios (**2.9.0**); todo es núcleo y llega con el merge. Una instancia que no haga
nada sigue funcionando: `wp hwe setup` y `modules` de `instance.config.json` hacen lo mismo y
`config.modules` no cambia de forma.

- **Lo que verás.** Bajo «Módulos» sale una entrada por cada módulo del catálogo con su plugin
  instalado (antes, solo Fidelización, Membresías, Landings y Banners). Un módulo de tu instancia
  registrado con `hwe_modules_catalog` sale también, con su id como etiqueta.
- **Dale forma con `hwe_modules_panel`** (opcional) desde `mu-plugins/instance/`, junto a
  `hwe_modules_catalog`. Ejemplo de una entrada que es solo un acceso, bloqueada y sin campos:

  ```php
  add_filter( 'hwe_modules_panel', static function ( array $modules ): array {
      $modules['example'] = [
          'label'  => 'Biblioteca de audios',
          'icon'   => 'dashicons-format-audio',
          'locked' => true,
          'links'  => [ [ 'label' => 'Administrar audios', 'url' => 'edit.php?post_type=example_audio' ] ],
      ];
      return $modules;
  } );
  ```

- **Si editaste `PanelMap.php`** para añadir una pestaña de módulo, quítala (el merge lo pisa) y
  declara el módulo en el catálogo y en `hwe_modules_panel`. Sus campos, en el grupo `instance`
  con `panel => ['tab' => '<id>']`.
- **Enlaces guardados a `#shipping`** siguen abriendo «Envíos»; la entrada del módulo es
  `#module-shipping`.
- **Permisos.** El interruptor exige `activate_plugins` además de `manage_options`; sin él se ve
  deshabilitado.

## 3.23 v2.17.0 → v2.18.0: cada instancia elige qué plugins de módulo lleva (nota de actualización)

Contrato sin cambios (**2.9.0**). **Si no haces nada, todo sigue como hoy**: los once plugins de módulo
siguen en disco y, mientras `wp hwe setup` no vuelva a ejecutarse con la clave `modules`, WordPress
los lista todos. Al volver a ejecutarlo con `modules`, el setup guarda esa lista como la elección de
la instancia y los módulos que no están en ella dejan de salir en *Plugins* y en *HWE Config →
Módulos* (ya estaban desactivados: el setup lo hacía antes también). Revisa que `modules` liste
**todo** lo que usas, incluido tu módulo propio si lo registraste con `hwe_modules_catalog`.

**Retirar los plugins no elegidos de una instancia ya creada.** Ejemplo: una tienda cuya
`modules` es `["shipping", "consent-log", "<su-módulo>"]` y que, por haberse creado antes, lleva en
disco los otros nueve. En el clon de desarrollo y después en el del servidor:

1. **Copia de seguridad** de la base de datos y de `wp-content` (`docs/RUNBOOK.md` §1). Ningún paso
   borra datos, pero un módulo retirado deja sus tablas y opciones donde están.
2. Comprueba la elección: `node tools/modules.mjs status` (lista los módulos, cuáles están en
   `modules` y cuáles en disco). Si un plugin tuyo declara `Requires Plugins: hwe-<id>`, ese id tiene
   que estar en `modules`.
3. Aplica la elección en WordPress (desactiva los no elegidos y guarda la elección):

   ```bash
   # local
   docker compose run --rm --entrypoint wp wpcli hwe setup /scripts/instance.config.json --path=/var/www/html
   # servidor
   docker compose -f docker-compose.prod.yml --env-file .env.prod --profile cli run --rm \
       --entrypoint wp wpcli hwe setup /scripts/instance.config.json --path=/var/www/html
   ```

   La salida dice qué desactivó. Un aviso «se conserva: lo exige …» significa que otro plugin activo
   depende de ese módulo: añádelo a `modules` (o retira antes ese plugin) y repite.
4. Saca del disco los no elegidos: `node tools/modules.mjs apply` (`--dry-run` para verlo antes).
   Quedan solo con su `README.md`; `git status` sigue limpio porque no es un borrado.
5. En el servidor, `docker compose -f docker-compose.prod.yml --env-file .env.prod restart wordpress wp-cron`
   (OPcache no revalida ficheros) y comprueba la tienda (`node tools/doctor.mjs`, compra de prueba).

**Los tests de los módulos retirados se saltan.** Desde la release que sigue a v2.18.0, la suite del
núcleo (`npx vitest run` en `frontend/`, `composer test` en `backend/`) detecta que un módulo
está fuera del disco (no existe `plugins/hwe-<id>/hwe-<id>.php`) y **salta** los tests que cargan
o leen su código, con el motivo «módulo «<id>» fuera del disco». Cuentan como *skipped*, nunca como
pasados: con `--display-skipped` (PHPUnit) o `--reporter=verbose` (Vitest) ves cuáles y por qué.
Un fallo en un test que no es de un módulo retirado sigue siendo un fallo. En v2.18.0 esos tests
fallaban en una instancia con módulos retirados: actualiza antes de usar `apply`, o da por buenos
solo esos fallos hasta entonces. Un test nuevo que dependa del código de un módulo lo carga con
`loadOwnFile()`, lo pide con `requireModules()` o el atributo `#[RequiresModules]`
(`backend/tests/Modules.php`), o va en un bloque `describeWithModule()`
(`frontend/tests/helpers/modules.ts`), para saltarse igual.

Desde ahí, los `git merge vX.Y.Z` siguientes actualizan los módulos elegidos y no devuelven los
demás. Para añadir o quitar un módulo más tarde: `docs/CREATE_INSTANCE.md`, «Módulos» (añadir:
`apply` y luego `wp hwe setup`; quitar: al revés).

**No borres las carpetas a mano ni con `git rm`**: cada actualización del framework que tocara esos
módulos daría conflictos y los ficheros nuevos volverían solos. Si ya lo hiciste, recupéralas
(`git checkout <commit-anterior> -- backend/wp-content/plugins/hwe-<id>`) y usa `tools/modules.mjs`.

## 3.24 v2.19.0 → v2.19.1: el CD con capas de Compose y basic auth (nota de actualización)

Contrato sin cambios (**2.9.0**); todo es núcleo (`.github/**`) y llega con el merge.

- **Si no usas el CD, nada.** Si lo usas, el clon del servidor (`DEPLOY_PATH`) tiene que poder
  hacer `git fetch` (en un repositorio privado, una deploy key de solo lectura) y **no tener
  cambios locales en ficheros versionados**: el CD ahora hace `git checkout --detach` del commit
  desplegado y se niega a desplegar encima de ellos. Compruébalo antes del primer despliegue:
  `git fetch --tags && git status --porcelain --untracked-files=no` (vacío). Lo que hayas
  cambiado a mano en el servidor, llévalo al repositorio.
- **Capa de Compose propia** (`COMPOSE_FILE=docker-compose.prod.yml:docker-compose.<capa>.yml` en
  `.env.prod`): el CD ya la respeta, sin hacer nada. Para que el job `config` de CI valide esa
  combinación, define la variable de repositorio `COMPOSE_FILE_PROD` con el mismo valor (o ponlo
  en `COMPOSE_FILE` de tu `.env.prod.example`). Si tu capa usa variables obligatorias
  (`${VAR:?}`) que el job no conoce, el paso falla: dales un valor por defecto en la capa.
- **Basic auth de pruebas:** crea en el entorno de GitHub (`staging`/`production`) el secreto
  `SMOKE_BASIC_AUTH` con `usuario:clave` para que el smoke check compruebe también `/`,
  `/robots.txt` y `/sitemap.xml`. Sin él, esas rutas se saltan con un aviso si responden 401;
  `/api/health?ready=1` sigue siendo obligatorio, así que tu basic auth tiene que dejar fuera
  `/api/health` (lo hace `caddy/site.d/basic-auth.caddy.example`).
- **`ADMIN_DOMAIN`:** con `caddy/conf.d/admin.caddy` copiado, tiene que tener valor. El CD lo
  comprueba antes de tocar la pila; a mano, `caddy validate` antes de `up -d` (`caddy/README.md`).
- **Volver atrás** con `image_tag`: lanza el workflow desde el tag anterior («Use workflow from»),
  para que el checkout del servidor y la imagen sean de la misma versión.
- Si tu instancia tiene un workflow de despliegue propio que llama
  `docker compose -f docker-compose.prod.yml`, quita el `-f` (o pásale todas las capas).

## 3.25 v2.19.1 → v2.20.0 (nota de actualización)

- **CI:** se dispara también en `master`, y el modo instancia se deduce de
  `tools/boundaries.local.json` si no tienes la variable `HWE_INSTANCE`. No hay que hacer nada; si
  la tenías puesta, sigue mandando (`false` fuerza el modo framework).
- **Copias cifradas y fuera del servidor (recomendado antes de salir a producción).**
  Reconstruye la imagen de copias (`docker compose build backup`: trae `age` y `rclone`) y
  sigue `docs/RUNBOOK.md` §1: `BACKUP_AGE_RECIPIENTS`, `BACKUP_RCLONE_REMOTE`,
  `BACKUP_REMOTE_RETAIN_DAYS` y la capa `docker-compose.backup-offsite.yml` en `COMPOSE_FILE`
  (si ya tienes capas, añádela a la lista y a `COMPOSE_FILE_PROD` del CI). Sin hacer nada, las
  copias siguen como antes, ahora con un aviso en cada corrida. Si tenías un cron del host que
  sincroniza `./backups`, cámbialo para subir solo `*.age` o quítalo si usas el remoto.
- **Firma de las llamadas internas (seguridad; BREAKING diferido a la v2.21.0).** El BFF y
  WordPress ya no se mandan el secreto en claro: firman cada llamada con HMAC-SHA256
  (`X-HWE-Timestamp`, `X-HWE-Content-SHA256`, `X-HWE-Internal-Signature`; formato en
  `backend/wp-content/mu-plugins/hwe-bff-secret.php`). Lo que tienes que hacer:
  1. **Relojes en hora.** El frontend y WordPress tienen que estar a menos de 5 minutos (NTP en
     el host basta; los contenedores usan su reloj). Con más deriva, WordPress responde 404 y el
     log dice «fuera de la ventana… NTP».
  2. **Código de instancia.** Si llamas a WordPress con `wpFetch` (o los clientes del núcleo) y
     compruebas con `hwe_has_internal_secret()`, no hay nada que cambiar. Si `wpFetch` recibe un
     `FormData`, un `Blob` o un stream, ahora lanza: envía JSON. Si una ruta tuya entrega
     secretos, pásale `true` (`hwe_has_internal_secret( $request, true )`) para exigir la firma
     con hora.
  3. **Scripts propios** que llamen a WordPress con `X-HWE-Internal-Secret` (o a
     `/api/revalidate` con `X-HWE-Signature`) siguen funcionando hasta la v2.21.0, con un aviso
     en el log; pásalos a la firma (en Node, `signInternalRequest()` de
     `frontend/src/lib/security/internal-secret.ts` hace la cuenta; en shell,
     `backend/scripts/lib/internal-sign.sh`, que ya usan `warm-cache.sh` y los `verify-*.sh` del
     núcleo desde la v2.20.1; en otro lenguaje, la receta está en la cabecera de
     `hwe-bff-secret.php`).
  4. **Cuando todo firme**, apaga la cabecera antigua: `HWE_INTERNAL_LEGACY_SECRET=false` en el
     `.env` (desde la v2.20.1 Compose la pasa al frontend y la define en WordPress; sin Compose,
     en el entorno del frontend y `define( 'HWE_INTERNAL_LEGACY_SECRET', false );` en
     `wp-config.php`). Solo `false`, `0`, `off` o `no` la apagan, a los dos lados.
     La v2.21.0 (como tarde, el 2027-03-31) la retira.
  **Orden del despliegue:** WordPress antes que el frontend, o los dos a la vez (un
  `docker compose up -d` de la release los recrea juntos). Un WordPress nuevo acepta al BFF viejo
  (cabecera antigua) y envía a `/api/revalidate` las dos firmas, para un frontend aún sin
  actualizar; un frontend nuevo contra un WordPress viejo recibiría 404 en todo, porque ya no
  envía el secreto.
- **Sitemap con fichas del CMS sin redesplegar (contrato 2.10.0, opcional; forma corregida en la
  v2.20.2).** Si tu instancia generaba sus entradas del sitemap antes del build (un script que
  escribía un JSON leído por `sitemap.pages`), puedes pasarlas a un proveedor en el registro de
  SERVIDOR, `src/instance/registry.server.ts` (`instanceServerRegistry.sitemap.dynamic`, con
  `import "server-only"`; el framework trae el fichero vacío):
  `{ id: "catalogo", tags: ["products"], load: sitemapEntries }`, con `sitemapEntries` importado
  de tu `lib/`. No lo declares en `registry.ts`: ese registro va al bundle del cliente y un
  lector del CMS rompe `next build`, también con un `import()` perezoso.
  `load` devuelve las entradas con rutas INTERNAS (`path`, y si hace falta `locales`, `paths`
  por idioma y `lastModified` ISO); el núcleo las guarda en la caché de datos con `tags`
  (etiquetas del núcleo o de tus `revalidationTags`) y `revalidate` (300 s por defecto), y las
  publica en `segment` (por defecto `catalogo`). Si el proveedor falla, el sitemap sale sin sus
  entradas y el log dice `instance.sitemap.provider_failed`. Sin el campo, nada cambia.

## 3.26 v2.20.0 → v2.20.1 (nota de actualización)

- **Escrituras firmadas: una sola vez.** WordPress registra la firma de cada escritura firmada
  con hora (todo lo que no es GET/HEAD ni una consulta GraphQL de solo lectura) durante su
  ventana y rechaza una repetida (404, «escritura firmada repetida» en el log). El BFF, WordPress
  y `backend/scripts/lib/internal-sign.sh` añaden a cada firma con hora un nonce aleatorio
  (`X-HWE-Nonce`, una línea `x-hwe-nonce:<valor>` al final del canónico), así que un reintento
  firma distinto. Un **script propio** que firme escrituras a mano sigue valiendo sin nonce, pero
  dos escrituras idénticas en el mismo segundo darían la misma firma y la segunda se rechazaría:
  añade el nonce (16–64 caracteres hex) como hace `signInternalRequest()`. Despliega WordPress y
  el frontend juntos (un frontend nuevo contra un WordPress viejo firmaría con una línea que éste
  no conoce). Con Redis como caché de objetos el registro es atómico; sin ella, va en transients.
- **Lecturas con la identidad de un cliente, siempre con hora.** Una firma sin hora con
  `X-HWE-Access-User` o `Authorization: Bearer` se rechaza; los clientes del núcleo ya no la envían.
- **Método reescrito.** Una ruta REST firmada con un método y reescrita a otro (`?_method=`,
  `X-HTTP-Method-Override`) se rechaza.
- **CDN delante de Caddy.** `TRUSTED_PROXY_COUNT` llega ya al frontend en producción. Si tienes
  un CDN en modo proxy, ponla a `2` y declara sus rangos en `trusted_proxies` de Caddy
  (`docs/DEPLOYMENT.md`, «IP real detrás de un CDN»); sin CDN no hay nada que hacer.

## 3.27 v2.20.1 → v2.20.2 (nota de actualización)

- **Proveedores dinámicos del sitemap: en `src/instance/registry.server.ts`.** En la v2.20.0
  y la v2.20.1 iban en `InstanceRegistry.sitemap.dynamic` con un `import()` perezoso, pero el
  registro normal está en el bundle del cliente y Turbopack sigue también esos `import()`: un
  proveedor que leyera WordPress rompía `next build` («depends on "server-only"»). El campo sale
  de `InstanceRegistry` y pasa al registro de servidor:
  1. Si no tienes `frontend/src/instance/registry.server.ts`, el merge de la release lo trae
     vacío (o cópialo del framework). Sin él, el núcleo no compila.
  2. Si declaraste `sitemap.dynamic` en `registry.ts`, muévelo a
     `instanceServerRegistry.sitemap.dynamic` de ese fichero e importa el lector de forma
     estática (`load: sitemapEntries`). `type-check` señala el campo que ya no existe.
  3. Solo el núcleo de servidor importa ese fichero; la regla «Registro de servidor» de ESLint
     lo impone, y `tests/unit/instance-registry-client-graph.test.ts` falla si `registry.ts`
     alcanza algún módulo `server-only`.

## 3.28 v2.20.x → v2.21.0 (nota de actualización)

- **Módulo nuevo `abandoned-carts` (opcional, apagado).** Sin encenderlo nada cambia. Para usarlo:
  1. Añade `abandoned-carts` a `modules` en `instance.config.json` y ejecuta `wp hwe setup`, o
     actívalo en HWE Config → Módulos. Las tablas se crean solas; empieza a contar desde ese momento.
  2. **Si tu checkout es propio**, llama a `checkoutApi.started()` una vez por visita con el módulo
     encendido. Si usas `CheckoutForm`, pásale
     `reportStart={isModuleEnabled(config, "abandoned-carts")}` como hace
     `app/[locale]/checkout/page.tsx`.
  3. **Si tu instancia modificó `store-client.ts` o `cart-session.ts`**, conserva en el merge las
     señales del carrito (`docs/FRONTEND_CONNECT.md`, «Registro de carritos»).
- **Contrato 2.11.0:** `InstanceServerRegistry.cartSource` (opcional) da el origen de cada carrito.
  Declararlo solo tiene sentido si la instancia ya guarda una atribución consentida.
- **Filtros del módulo** (opcionales, `docs/PLUGIN_DEVELOPMENT.md`). Si tu tienda tiene **estados de
  pedido propios** que significan «hecho, falta cobrarlo», decláralos con
  `hwe_abandoned_carts_awaiting_statuses` o acabarán contando como abandonados.
- **Si tu instancia ya llevaba una copia propia de este registro** (mu-plugin con las mismas clases
  `HWE_Abandoned_Carts*`), retírala antes de encender el módulo: las dos a la vez son un error fatal de
  PHP. Las tablas `hwe_carts` y `hwe_cart_items` se reutilizan con su historial; el módulo les añade la
  columna `scope` al arrancar.
- **Vuelta atrás:** apaga el módulo. Las tablas `hwe_carts` y `hwe_cart_items` se quedan sin escribir.

## 4. Reglas para el framework (para que esto siga funcionando)

- Todo cambio de núcleo se publica como release taggeada + entrada de CHANGELOG.
- Un cambio que exija tocar código de instancia se marca **BREAKING** en el CHANGELOG con su
  instrucción de migración.
- El núcleo no importa código de instancia (regla de lint en `eslint.config.mjs`) — esto es lo
  que hace que los merges de arriba sean limpios.

## 5. v1 → v2: guía de migración

La v2.0.0 se publica en **un único salto**: no hay versiones intermedias. Esta guía sirve a una
instancia derivada del framework v1 (un clon que divergió). Una instalación nueva no migra nada:
parte de `docs/CREATE_INSTANCE.md`.

### Antes de empezar

1. **Haz una copia** (`sh backend/scripts/backup.sh`) y comprueba que es restaurable
   (`docs/RUNBOOK.md`).
2. **Producción: fija el volumen de la base de datos.** Pon en `.env.prod` `HWE_DB_VOLUME=<tu
   volumen actual>` (`docker volume ls | grep db_data`) y `COMPOSE_FILE=docker-compose.prod.yml`.
   Sin lo primero, `up` falla con «external volume … not found» (no arranca con la base vacía).
3. **Genera los secretos nuevos** que v2 exige y que v1 no tenía: `CSRF_SECRET` (sin valor de
   reserva), `HWE_SECRETS_KEY`, `HWE_2FA_KEY` (estables: no las cambies después) y
   `WP_ADMIN_PASSWORD`. `ALLOWED_ORIGIN` debe ser exactamente el `Origin` del navegador. El
   arranque en producción **aborta** si algo de esto falta o es el valor por defecto
   (`docs/CONFIGURATION.md`, «Seguridad y sesión»).
4. **El build del frontend exige `--build-arg WORDPRESS_PUBLIC_URL`** (CSP e imágenes). El CD y
   `docker compose … build frontend` ya la pasan; defínela en `.env.prod` si difiere de
   `https://<PUBLIC_DOMAIN>`.

### Orden recomendado

1. Sigue §3 hasta el merge del tag `v2.0.0` y resuelve conflictos con la regla de §1.
2. Aplica, en este orden, los pasos de las nueve secciones siguientes que te afecten: primero las
   de **infraestructura y seguridad** (5.6), después las de **contrato de instancia** (5.1–5.3), y
   por último las de **datos y módulos** (5.4, 5.5, 5.7–5.9).
3. Recrea los servicios: `docker compose -f docker-compose.prod.yml up -d` (toda la pila; el
   contenedor `backup` con `--force-recreate`). La caché de objetos de WordPress se rehace (cambia
   el prefijo de Redis).
4. Verifica (§3, pasos 5 y 6) y repasa el registro de §6 buscando entradas de áreas que uses y no
   aparezcan aquí.

### 5.1 El código de tu instancia vive en rutas reservadas

- **Qué cambia.** Todo lo propio de una instancia va en `backend/wp-content/mu-plugins/instance/`
  (o en un plugin `hwe-instance-<slug>`) y en `frontend/src/instance/`. El framework no las toca
  nunca. Los ajustes propios del Control Center cuelgan del nuevo grupo raíz `instance` y salen por
  `/wp-json/hwe/v1/config` en `instance.<grupo>.<campo>`.
- **Por qué.** En v1 el código de instancia se mezclaba con el del núcleo (p. ej. dentro del
  directorio del Control Center) y cada actualización generaba conflictos. Una puerta en CI
  (`.github/scripts/check-anti-instance.sh`) impide que vuelva a colarse.
- **Pasos.**
  1. Mueve tus archivos de instancia a `mu-plugins/instance/` (el cargador `hwe-instance-loader.php`
     carga los `.php` de primer nivel en orden alfabético; usa prefijos numéricos si importa el
     orden). Un archivo roto se registra y no tumba el sitio.
  2. Quita del `.gitignore` las dos líneas que ignoran esa carpeta, para versionar la tuya.
  3. Declara tus campos con el filtro `hwe_control_center_schema` **dentro de `instance`**: una
     clave raíz nueva se descarta y se registra.
  4. Si añadías tipos de campo, regístralos con `hwe_control_center_field_types`.
- **Datos.** Sin migración: los valores guardados no cambian de sitio. Referencia:
  `docs/PLUGIN_DEVELOPMENT.md §0` y los `README.md` de las dos carpetas `instance/`. Registro: §6,
  «Contrato de instancia (F2)».

### 5.2 `src/instance/` y el `InstanceRegistry`

- **Qué cambia.** El núcleo ya no contiene tablas con datos de instancia: las declara la instancia en
  `frontend/src/instance/registry.ts`, que exporta un `InstanceRegistry` (**solo datos**, nunca
  componentes): `revalidationTags`, `landings`, `productFields` y `decorPresets`. Es el **único**
  módulo de instancia que el núcleo importa. `SiteConfig` gana `instance` (tipado con
  *module augmentation* en `config.d.ts`) y `modules`.
- **Por qué.** Para que el núcleo se actualice sin conocer a ninguna instancia. Una regla de ESLint
  impide que `lib/`, `app/api/`, `proxy.ts` y `components/ui/` importen `@/components/**` (salvo
  `ui/`) o `@/instance/**` (salvo `registry`); `import type` también cuenta.
- **Pasos.**
  1. Copia `registry.ts` y `config.d.ts` del framework si no los tienes y rellena lo que uses.
  2. Mueve tu dominio (fetchers, formato, validación) a `src/instance/lib/`.
  3. Si el núcleo te fallaba al importar código tuyo, haz que el núcleo lo reciba por el registro (o
     que la vista de tu instancia lo importe); no al revés.
  4. Si construyes un `SiteConfig` literal en tus tests, añade `modules` e `instance`.
- **Datos.** Ninguno. Referencia: `frontend/src/instance/README.md` y `examples/instance-minimal/`
  (el job «contrato» de CI lo superpone al repo y ejecuta la batería).

### 5.3 `hwe_control_center_saved` sustituye a las acciones con nombre de instancia

- **Qué cambia.** El panel ya no lee claves del POST que no cuelguen del schema. Para reaccionar a
  «Guardar», engánchate a la acción `hwe_control_center_saved($publicData, $rawPost)`, que se
  dispara tras guardar y **antes** de revalidar. También la dispara `wp hwe setup` (con el JSON
  como `$rawPost`).
- **Por qué.** Cada instancia añadía una acción con su propio nombre y el núcleo conocía sus
  claves; era acoplamiento de instancia dentro del núcleo.
- **Pasos.** Cambia `add_action('hwe_control_center_<cosa>_save', …)` por
  `add_action('hwe_control_center_saved', fn(array $publicData, array $rawPost) => …, 10, 2)`.
  **Sanea siempre `$rawPost`** (llega sin sanear). Persiste ahí lo que gestione tu código (post meta,
  tablas propias).
- **Datos.** Ninguno. Registro: §6, «Contrato de instancia (F2)» y «Control Center (F3)».

### 5.4 Los nombres GraphQL de las traducciones

- **Qué cambia.** Desaparecen los campos por idioma (`titleEn`, `excerptEn`, `contentEn`,
  `seoTitleEn`, `seoDescriptionEn`, `nameEn`, `shortDescriptionEn`, `descriptionEn`, `slugEn`…).
  Cada tipo traducible expone `translation(locale: "en") { title excerpt content seoTitle
  seoDescription name shortDescription description slug }` (mismos valores; `null` si no hay
  traducción), y `hweSlugFromEn(postType, slugEn)` pasa a `hweSlugFrom(postType, locale, slug)`. Los
  idiomas son los secundarios de `i18n.locales` (N idiomas, no uno). Los campos de config
  traducibles (`brand.tagline`, `brand.description`, `geo.faq`, `geo.faq_payments`) dejan de tener
  una hermana `_en` fija y generan `<campo>_<idioma>`.
- **Por qué.** Un segundo idioma fijo no escala: una tienda en tres idiomas necesitaba código de
  núcleo. Ahora el idioma es configuración y cada uno tiene su slug (con 308 a la URL canónica).
- **Pasos.**
  1. Declara `i18n.locales` en `instance.config.json` (los secundarios; `brand.locale` es el
     principal) y haz que `frontend/src/i18n/routing.ts` coincida: el arranque avisa si divergen.
  2. Si tu instancia los trae, borra de `mu-plugins/` los cinco mu-plugins de traducción
     (`hwe-content-translation`, `hwe-slug-translation`, `hwe-category-translation`,
     `hwe-tag-translation`, `hwe-blog-category-translation`): los sustituye `hwe-content-i18n`.
     Eran de instancias derivadas, no del núcleo v1: un clon sin ellos no tiene nada que borrar.
  3. Migra tus consultas GraphQL propias a `translation(locale: …)` y tus helpers
     `pickLocalized(es, en, locale)` a `pickLocalized(entity, campo, locale)`. Los lectores del
     catálogo y del blog reciben ahora el idioma; los enlaces a fichas pasan por
     `productHref`/`categoryHref`/`blogPostHref`.
  4. Crea `messages/<idioma>.json` por cada idioma nuevo (`npm run i18n:check` exige la paridad).
- **Datos.** **Sin migración de datos:** las metas (`_hwe_title_en`, `_hwe_slug_en`…) son las mismas,
  así que lo ya traducido al inglés sigue valiendo. Registro: §6, «Traducción de contenido (F5)».

### 5.5 La moneda se pasa siempre a los formateadores

- **Qué cambia.** `formatPrice(precio, moneda, locale, decimales?)` y
  `formatStoreAmount(importe, minorUnit, moneda, locale)` **exigen** moneda y locale: ya no hay una
  moneda con formato fijado en el código. En servidor, la moneda sale de
  `getSiteConfig().ecommerce.currency` (o del `currency_code` de la Store API); en cliente, de los
  hooks `useFormatPrice()` / `useFormatStoreAmount()`. Los decimales salen de WooCommerce
  (`ecommerce.price_decimals`, calculado).
- **Por qué.** Los importes se formateaban siempre en un idioma y una moneda concretos, y una
  tienda sin decimales no podía configurarse.
- **Pasos.** Fija `ecommerce.currency` en `instance.config.json` (el defecto es `EUR`; se
  sincroniza con WooCommerce) y `ecommerce.country`. Actualiza en tu UI cada llamada a los
  formateadores y cada uso de `CurrencyProvider` (el layout raíz del starter ya lo monta).
- **Datos.** Ninguno. Registro: §6, «Control Center (F3)».

### 5.6 WordPress solo atiende al BFF (secreto interno)

- **Qué cambia.** El mu-plugin `hwe-bff-only` responde **404** a `/graphql`, `?graphql`,
  `wc/store/*`, `hwe/v1/auth/*` y `hwe/v1/consent/*` salvo que la petición traiga
  `X-HWE-Internal-Secret` con el valor de `HWE_REVALIDATION_SECRET` (o venga de WP-CLI). El BFF lo
  envía en todas sus llamadas (`wpFetch` y los clientes de GraphQL, wc/v3 y Store API). Se elimina
  `NEXT_PUBLIC_WORDPRESS_API_URL` y `lib/graphql-client.ts` pasa a `server-only`: el navegador no
  habla con WordPress.
- **Por qué.** Cualquiera podía saltarse el BFF (CSRF, rate-limit, autorización) llamando a WordPress
  directamente. Ahora la superficie pública de WordPress es solo `wp-admin` y las rutas firmadas.
- **Pasos.**
  1. **WordPress nativo (modo híbrido):** define `HWE_REVALIDATION_SECRET` en su `wp-config.php` con el
     mismo valor que `frontend/.env.local`. En Docker ya lo hace el compose.
  2. **Consumidores propios del lado servidor** (un script, otro BFF): envía la cabecera en cada
     llamada. Quita `NEXT_PUBLIC_WORDPRESS_API_URL` de `.env*`, compose, CI y build; si un componente
     de cliente importaba `fetchGraphQL`, el build fallará: pásalo por un Route Handler.
  3. Una ruta nueva del BFF no debe usar `fetch` a WordPress por su cuenta: usa `wpFetch` (un test
     lo comprueba).
  4. Verifica con `sh backend/scripts/verify-security.sh`.
- **Qué deja de funcionar:** el IDE GraphiQL y los bloques de carrito de WooCommerce en el editor
  (llamaban a esas rutas desde el navegador). **Datos:** ninguno. Registro: §6, «Seguridad (F1)»,
  «Operación (F1)» e «Infraestructura y CD (F4)».

### 5.7 Los mu-plugins de v1 que pasan a módulo

- **Qué cambia.** La funcionalidad opcional deja de ser un mu-plugin siempre activo y pasa a ser un
  **módulo**: un plugin `hwe-<id>` que se enciende por instancia. Catálogo en v2.0.0: `banners`,
  `shipping`, `product-landing`, `landings`, `consent-log`, `site-reviews`, `coupon-rules`,
  `customer-identity` y `external-integration` (el catálogo vigente añade `loyalty`). La config
  pública expone `modules: { <id>: boolean }`.
  Con un módulo apagado, su lector devuelve vacío, sus rutas del BFF responden 404 y su UI no se pinta.
- **Por qué.** Una instancia sin envío por ciudad o sin documento de identidad no debe cargar ni
  exponer esa funcionalidad.
- **Pasos.**
  1. Lista los módulos que usas en `modules` de `instance.config.json`: `wp hwe setup` **activa los
     listados y desactiva los demás** del catálogo (sin la clave no toca ningún plugin).
  2. Borra de `mu-plugins/` los archivos que el módulo sustituye: el mu-plugin de identidad
     (`hwe-customer-identity.php`), el de tarifa plana y umbral de envío
     (`woocommerce-shipping-config.php`) y los de acceso y guarda de GraphQL de un integrador
     (`hwe-*-access.php`, `hwe-*-graphql-guard.php`). El de correos de marca
     (`woocommerce-email-branding.php`) lo cubre `hwe-email-chrome` del núcleo.
  3. `<INTEGRADOR>_ALLOWED_IPS` pasa a `HWE_INTEGRATION_ALLOWED_IPS` (compose, `.env`, `.env.prod`).
  4. Si usabas `landing_pages` en la config, pasa a `landings.registry` y `landings.editorial.<id>`
     (siembra de nuevo con `wp hwe setup` o mueve lo guardado).
  5. Comprueba con `sh backend/scripts/verify-modules.sh` que cada módulo apagado desaparece del todo.
- **Datos.** **Sin migración** para los CPT y metas de `customer-identity` y `external-integration`
  (son las mismas). **`shipping` sí cambia de modelo y no se migra:** las ciudades con el modelo anterior
  (importe único y casilla de envío gratis en la ciudad) no producen tarifa hasta reconfigurarlas con un
  tipo y opciones de entrega; wp-admin las lista (ver §6, «Módulo `shipping`»). Para `landings`, los campos `*_en` pasan a variantes por
  idioma (`title_en`, `title_pt_br`…) y hay que mover la config guardada. Registro: §6, un apartado
  «Módulo …» por cada uno.

### 5.8 Banners: `mandala_presets` → `decor_presets`

- **Qué cambia.** El módulo `banners` adopta el modelo **tipo × locación** (tipos `carousel`,
  `band`, `allies`, `page_hero`, `landing`; locación `home` por defecto) y desaparecen las posiciones
  `hero`/`middle`/`bottom`. Los visuales decorativos de plantilla se declaran en
  `InstanceRegistry.decorPresets` (clave → `{ src, invert? }`) y en el filtro
  `hwe_banners_decor_presets`, con las **mismas claves** en los dos lados (hay un test de paridad).
  El JSON del slide pasa de `mandalaMode`/`mandalaSvg`/`mandalaPreset` a
  `decorMode`/`decorSvg`/`decorPreset`.
- **Por qué.** Los presets eran una tabla de una marca concreta dentro del núcleo; ahora es dato de la
  instancia. Los tipos y locaciones permiten banners en más sitios que la portada.
- **Pasos.** Renombra el filtro `hwe_banners_mandala_presets` → `hwe_banners_decor_presets`; declara
  `decorPresets` en `registry.ts`; sustituye `getBannerPlacement(placement, locale)` por
  `getBanner(type, location, locale, { enabled })` / `getBanners(locale, location)`; la REST pasa a
  `GET /banners[/{type}]?location=&lang=`. Enciende el módulo (`"banners"` en `modules`).
- **Datos.** **Sin migración:** los slides guardados con `mandala_*` se leen con las claves nuevas y
  se reescriben al guardar. Si tenías banners por posición, vuelve a crearlos eligiendo el tipo (el
  plugin de v1 no llegó a publicarse). Registro: §6, «Módulo `banners` (F5)».

### 5.9 Campos de producto y detalles de línea declarativos

- **Qué cambia.** Un dato propio de producto (modo de uso, composición…) ya no necesita un mu-plugin
  con su caja y su campo GraphQL: se declara con el filtro `hwe_product_fields` (y en
  `InstanceRegistry.productFields`). En GraphQL, en vez de un campo por dato (`Product.dosage`,
  `dosageEn`…), `Product.hweFields(locale)` devuelve pares `{ key, value }` ya resueltos al idioma;
  el frontend los lee como `product.fields.<clave>`. Del mismo modo, un dato por línea de pedido
  (dedicatoria, talla…) se declara con `hwe_order_item_details` y viaja en `extensions.<clave>` de
  `cart/add-item`.
- **Por qué.** Cada dato exigía código de núcleo duplicado (cajas, GraphQL, Store API, correos).
- **Pasos.** Borra los mu-plugins que cableaban a mano esos campos o la Store API y declara los datos.
  Migra las consultas a `hweFields(locale: $locale) { key value }` (la consulta `ProductBySlug` gana
  `$locale`) y tipa tus claves por *augmentation* de `ProductFieldValues`. Evita las claves reservadas
  (`name`, `short_description`, `description`, `seo_title`, `seo_description`, `slug` y el prefijo
  `landing_`).
- **Datos.** **Sin migración:** la meta `_hwe_<clave>` (y `_hwe_<clave>_en`, que pasa a ser la variante
  de idioma) es la que ya guardaban esos mu-plugins; el campo declarado debe llamarse como el sufijo tras
  `_hwe_`. En los detalles de línea, si ya guardabas el dato con otra clave visible, decláralo con
  `meta_key` para no romper pedidos anteriores ni sus correos. Registro: §6, «Campos de producto
  declarativos (F5)» y «Detalles de línea de pedido (F5)».

### Paquetes por país y otras acciones puntuales

No son uno de los nueve cambios, pero te pueden pedir acción: los tipos de documento y las ciudades
salen ahora del **paquete de país** (`ecommerce.country`; para otro país, un paquete con
`hwe_geo_packs`), y un estado que no resuelve en el paquete da **422** (v1 caía en silencio a un valor
por defecto); el sitemap es un **índice segmentado** (`app/sitemap.ts` desaparece); el consentimiento
de analítica pasa a la generación 2 (se vuelve a preguntar a todos). El detalle de estas y de las
demás entradas, en §6.

## 6. v1 → v2: registro detallado de cambios incompatibles

> Referencia completa, **una entrada por cambio**, ordenada por área de trabajo (no por
> importancia): la guía de §5 es el camino recomendado y esta sección es el detalle al que
> remite. Una entrada marcada **(contrato)** afecta a un frontend que llame directamente al BFF o
> a WordPress sin usar el de este repo; **(breaking)** exige una acción manual.

### Seguridad (F1)

- **El BFF vuelve a poder leer y escribir en wc/v3.** WooCommerce solo acepta Basic con consumer
  key/secret cuando `is_ssl()` es true, y el BFF le habla por HTTP en la red interna
  (`http://wordpress:80`): sin `X-Forwarded-Proto: https`, **toda** llamada a wc/v3 (pedidos,
  cuenta, direcciones, reseñas y marcar pagado un pedido desde el webhook de la pasarela)
  respondía 401 `woocommerce_rest_cannot_view`, mientras GraphQL y la Store API (sin ck/cs)
  seguían funcionando. `wcFetch` manda la cabecera cuando `WC_API_URL` es `http://`. Un frontend
  propio que llame a wc/v3 por HTTP interno necesita lo mismo.
- **«Cerrar sesión en todos los dispositivos» y el cambio de contraseña cierran de verdad las
  demás sesiones.** El plugin WPGraphQL JWT Authentication (0.7.0) rotaba el secreto del
  usuario pero **nunca lo comparaba** con el del refresh token: tras `logout-all`, el refresh
  token anterior seguía renovando sesión (duran 365 días). `hwe-auth.php` filtra ahora
  `graphql_jwt_auth_validate_token` y exige que el `user_secret` sea el vigente. Efecto al
  actualizar: los refresh tokens emitidos hasta hoy siguen valiendo (llevan el secreto actual);
  solo dejan de valer los que se rotan a partir de ahora.
- **Cambiar la contraseña funciona para los clientes.** El BFF la cambiaba con
  `POST wp/v2/users/<id>`, ruta que `security.php` retira (anti-enumeración) a quien no puede
  listar usuarios: un cliente recibía 404 y «No se pudo cambiar la contraseña». Ahora usa
  `POST hwe/v1/auth/change-password` (solo BFF y con sesión): WordPress verifica la contraseña
  actual y, tras 5 intentos fallidos, bloquea 15 minutos. **(contrato)** Un frontend propio que
  llame a `wp/v2/users/<id>` para cambiar la contraseña debe pasar a este endpoint.
- **Desactivar el 2FA funciona.** La ruta `PUT hwe/v1/auth/2fa-secret` declaraba `secret` como
  `string` y el BFF manda `null` para desactivar: WordPress respondía 400 siempre, con TOTP y con
  código de recuperación. Ahora acepta `string|null`.
- **Next 16.4.0 y React 19.3.0.** Tras actualizar, `npm install` en `frontend/`; las instancias
  que fijaban `next` por debajo de 16.3.3 estaban expuestas a una ejecución remota sin
  autenticar en `/_next/image`.
- **La config remota ahora se aplica de verdad.** El `deepMerge` de la v1.0 descartaba todo
  valor remoto escalar: una instancia clonada renderizaba siempre los valores por defecto. Tras
  actualizar, el sitio pasa a mostrar la marca, la paleta, la moneda y los flags **reales** del
  Control Center: revísalos antes de desplegar. Un campo remoto con la forma equivocada (objeto
  frente a lista o texto) se ignora y se registra `site_config.shape_mismatch`.
- **Los webhooks firmados dejan de recibir 403** con `ALLOWED_ORIGIN` configurado. La barrera
  de Origin exime una **lista cerrada** (`lib/security/signed-routes.ts`): `/api/revalidate`,
  `/api/webhooks/woocommerce/order-{created,updated}` y `/api/payments/webhook/<proveedor>`. Un
  webhook propio nuevo debe añadirse a esa lista y verificar su firma antes de actuar.
- **(contrato) `ephemeralToken` de `POST /api/auth/login` ya no es un JWT**, sino un id opaco
  de un solo uso: las credenciales se quedan en Redis hasta verificar el segundo factor. Sin
  Redis, el login de un usuario con 2FA responde 503 (falla cerrado). `verify-2fa` invalida el
  id tras 5 códigos incorrectos (429).
- **(contrato) El alta de 2FA ya no envía el secreto a ningún tercero.** `GET /api/auth/2fa/qr`
  lo genera el BFF por sesión (no acepta parámetros); `api.qrserver.com` sale de la CSP. Si tu
  frontend pintaba el QR por su cuenta, usa ese endpoint o muestra solo el código manual.
- **(contrato) `POST /api/auth/2fa/setup` y `activate` exigen el email verificado** (403).
- **(contrato) WordPress `PUT hwe/v1/auth/2fa-secret` exige prueba de posesión.** Activar pide
  `code` (TOTP del secreto que se guarda); desactivar, `code` del secreto activo o
  `recovery_code`. Con el 2FA ya activo, registrar otro secreto responde 409. El BFF ya lo
  reenvía; un cliente propio que llamara al endpoint sin código recibirá 403.
- **(contrato) WordPress `forgot-password` y `send-verification` solo aceptan `frontend_url` y
  `verification_url` de un origen de `HEADLESS_ALLOWED_ORIGINS`/`HEADLESS_FRONTEND_URL`** (400
  si no). Comprueba que coincide con `NEXT_PUBLIC_SITE_URL` en cada entorno.
- **(contrato) `send-verification` responde 502 si `wp_mail()` falla** (antes, 200).
- **Sin clave de cifrado de reserva.** Si no hay `HWE_2FA_KEY`, `AUTH_KEY` ni
  `GRAPHQL_JWT_AUTH_SECRET_KEY`, activar 2FA responde 500 y se registra `[hwe] auth:`; un
  secreto cifrado antes con la clave literal pública (`hwe-insecure-2fa-key`) deja de poder
  descifrarse: desactiva y vuelve a activar el 2FA con una clave real.
- **Los secretos del Control Center (pasarelas, SMTP) tampoco tienen clave de reserva.** Sin
  `HWE_SECRETS_KEY`, `AUTH_KEY` ni `SECURE_AUTH_KEY` se tratan como vacíos y se registra
  `[hwe] control-center:`; **sin clave no se guarda nada** (`SecretsStorage::setAll()` pasa a
  devolver `bool`, `false` = no se escribió), para no destruir los secretos ya guardados.
  Una instalación que cifró con la clave literal `hwe-fallback-insecure-key` debe definir una
  clave real y **volver a introducir** las credenciales.

- **`CSRF_SECRET` es obligatorio y sin reserva.** Ya no se degrada a `GRAPHQL_JWT_AUTH_SECRET_KEY`
  ni a la literal `insecure-dev-csrf-secret`: sin él, `/api/csrf` y toda escritura devuelven 500.
  Una instancia que no lo tuviera definido (y viviera de la reserva) debe añadirlo. Un token
  firmado con cualquiera de las reservas antiguas deja de ser válido: los usuarios obtienen uno
  nuevo al recargar.
- **`ALLOWED_ORIGIN` es obligatoria y el guard de arranque la comprueba** (en producción aborta;
  en desarrollo avisa): URL absoluta **https** (solo `localhost`/`127.0.0.1`/`[::1]` pueden ir
  por http, porque `next start` fija `NODE_ENV=production` y así arrancan el e2e y la pila local)
  y **exactamente** el `Origin` del navegador: sin barra final, ruta, credenciales, mayúsculas ni
  `:443`. La comparación es literal; con otra forma, toda escritura respondía 403 sin aviso.
- **(contrato) `POST /api/payments/create` solo acepta un `returnUrl` del propio sitio** (422
  si su origen no es `ALLOWED_ORIGIN`). Se entrega a la pasarela como destino del redirect
  post-pago, y sin esta barrera el endpoint era un redirect abierto vía un tercero. El frontend de
  este repo ya compone la URL con `window.location.origin`; si el tuyo enviaba otra, omite el
  campo (se usa `NEXT_PUBLIC_PAYMENT_RETURN_URL` o `/checkout/return`).
- **(contrato) `POST /api/store/reviews/[productId]` ya no acepta `name` ni `email`.** El autor
  (`reviewer` y `reviewer_email`) sale siempre del perfil WooCommerce de la sesión; si lo envías,
  se ignora. Antes cualquier petición directa podía publicar una reseña atribuida a un tercero.
  Si tu perfil no tiene nombre se publica como «Cliente». El `ReviewForm` del starter pierde esos
  dos campos (y las claves `products.reviewName`/`reviewEmail` de los mensajes, sustituidas por
  `reviewAuthorNote`); `reviewApi.create` ya no los admite.
- **(contrato) Wishlist, `2fa/disable` y `verify-email` validan el cuerpo con Zod y responden
  422 con `{ error, details }`.** Cambios de comportamiento: un `productId` de wishlist debe ser
  entero positivo (antes se aceptaba `-3` o `1.5`); `recoveryCode` en blanco ya no cae al TOTP
  (422); un `token` de `verify-email` de más de 200 caracteres se rechaza; y un cuerpo `null`
  pasa de 500 a 422.
- **(contrato) Rate-limit en tres lecturas/entradas que no lo tenían** (429 con `Retry-After`;
  fail-open si Redis no responde): `POST /api/revalidate` (120/min por IP, el mismo techo que los
  webhooks de pedido), la **búsqueda** de `GET /api/store/products?search=` (20/min por IP; el
  listado sin búsqueda no se limita) y `GET /api/store/cart` (30/min por IP y carrito). El cliente
  del carrito ya trata un error como «carrito no disponible».
- **(contrato) Los webhooks de pedido (`order-created`/`order-updated`) rechazan un `payload.id`
  que no sea un id de pedido** (entero positivo, número o texto numérico) con 400, en lugar de
  usarlo tal cual en la clave de Redis del estado.
- **Un único `verifyHmacSignature`** (`lib/security/webhook.ts`) verifica las firmas de
  WooCommerce (base64) y de HWE (hex con `sha256=`, prefijo obligatorio). Compara la firma
  codificada tal como llega, no los bytes decodificados, y falla cerrado con un secreto vacío. Un
  webhook propio nuevo debe usarlo en vez de reimplementar el HMAC.
- **Los tokens de diseño se validan por tipo antes de inyectarse en el `<style>`.** Antes, un
  valor como `red; } </style><script>…` en un color o una fuente del Control Center cerraba el
  `<style>` e inyectaba HTML/JS. Ahora un color solo puede ser `#rrggbb` (lo mismo que ya
  guardaba el panel) y un nombre de fuente solo letras, dígitos, espacios, guiones y apóstrofes
  (máx. 100); el que no cumple cae al valor por defecto de `CONFIG_DEFAULTS` y se registra
  `design.token_invalid` (una vez por valor y proceso). Si tu config tenía un color en otro
  formato (`rgb()`, `#fff`), pasará a mostrarse con el valor por defecto: corrígelo en el panel.
  Cada entrada de `TOKEN_MAP` declara su `kind` (`color`, `font` o `length`); una instancia que
  amplíe `lib/config/tokens.ts` debe indicarlo.
- **`sanitizeHtml` fuerza `rel="noopener noreferrer"` en todo enlace que abre otra ventana**
  (`target="_blank"` en cualquier grafía y nombres de ventana; solo `_self` queda exento). Se
  fusiona con el `rel` del CMS (p. ej. `nofollow`) y se elimina `opener`. El hook se registra una
  vez al importar el módulo.
- **(contrato) Cambiar la contraseña cierra las demás sesiones y conserva la actual.**
  `POST /api/auth/change-password` rota el secreto JWT del usuario en WordPress (`logout-all`),
  lo que invalida todos sus refresh tokens, también el de este dispositivo; por eso reemite la
  sesión actual iniciando sesión con la contraseña nueva, guarda las cookies nuevas y revoca el
  access token anterior. Los access tokens de otros dispositivos caducan solos (~5 min). La
  respuesta pasa de `{ ok }` a `{ ok, otherSessionsRevoked, sessionKept }`: si alguno es `false` la
  contraseña **sí** cambió, pero hay que avisar al usuario (`otherSessionsRevoked: false` = sus
  otras sesiones siguen abiertas; `sessionKept: false` = debe volver a iniciar sesión). El
  `ChangePasswordForm` del starter ya lo hace (claves `changePassword.successSessionsPending` y
  `successReloginNeeded`); `revokeAllSessions` devuelve ahora un booleano.
- **`change-password` verifica la contraseña actual con el email de la cuenta**, no con el id
  numérico de la sesión, que `wp_authenticate` no acepta (la verificación fallaba siempre). Un
  fallo de red o HTTP al verificar responde 502 en vez de «contraseña incorrecta».
- **(contrato) GraphQL, la Store API y `hwe/v1/auth|consent` solo atienden al BFF, con un secreto
  compartido.** El nuevo mu-plugin `hwe-bff-only` responde **404** a `/graphql`, `?graphql`,
  `wc/store/*`, `hwe/v1/auth/*` y `hwe/v1/consent/*` (por ruta y por `?rest_route=`) salvo que la
  petición traiga `X-HWE-Internal-Secret` con el valor de `HWE_REVALIDATION_SECRET`
  (comparación en tiempo constante) o venga de WP-CLI. El BFF lo envía en **todas** sus llamadas
  a WordPress (`internalSecretHeaders()` en los clientes de GraphQL, wc/v3 y Store API; `wpFetch`
  para el resto). Sin `HWE_REVALIDATION_SECRET` en `wp-config.php` falla cerrado y lo registra
  (`[hwe] bff-only: …`). Qué debes hacer:
  - **WordPress nativo (modo híbrido):** define `HWE_REVALIDATION_SECRET` en su `wp-config.php`
    con el mismo valor que `frontend/.env.local` (en Docker ya lo hace `docker-compose*.yml`).
  - **Consumidores propios del lado servidor** (un script, otro BFF, `examples/minimal-consumer`):
    envía la cabecera en cada llamada. Un navegador ya no puede llamar a estas rutas.
  - Dejan de funcionar el IDE GraphiQL de WPGraphQL y los bloques de carrito de WooCommerce en el
    editor, que llamaban a estas rutas desde el navegador.
  - La heurística de red de versiones anteriores (sin `X-Forwarded-For` + IP privada) queda
    detrás de `HWE_BFF_TRUST_PRIVATE_NETWORK` (constante PHP), **desactivada por defecto**.
- **(contrato) Se elimina `NEXT_PUBLIC_WORDPRESS_API_URL`** y la rama de navegador de
  `lib/graphql-client.ts`, que ahora es `server-only`: el navegador no habla con WordPress. Quita la
  variable de tus `.env*`, `docker-compose*.yml`, CI y del build de la imagen; si un componente de
  cliente importaba `fetchGraphQL`, el build fallará y debe pasar por un Route Handler. Para
  autorizar las imágenes de WordPress (CSP y `next/image`) ahora se usa `WORDPRESS_PUBLIC_URL`
  (variable de servidor, presente en el **build**; por defecto `http://localhost:8080`). El CSP ya
  no incluye el CMS en `connect-src`. Los workflows de CI pasan a definir
  `WORDPRESS_INTERNAL_API_URL`.
- **Toda llamada a WordPress pasa por un cliente que añade el secreto.** Una rutina nueva no debe
  construir URLs de WordPress ni llamar a `fetch` por su cuenta: usa `wpFetch` (`lib/wordpress/
  internal-fetch`). El test `lib/security/wordpress-calls.test.ts` lo impone sobre todo el código.
- **`wp-login.php` tiene rate-limit: 5 intentos (POST) cada 5 minutos por IP.** El mu-plugin
  `rate-limit.php` solo cubría `/graphql` y `/wp-json/`, y `wp-login.php` es el único login humano
  permitido: sin límite se podían probar contraseñas sin fricción. Superarlo responde 429 con
  `Retry-After`; cargar la página (GET) no cuenta. También limita el envío de «he olvidado mi
  contraseña» de WordPress. Presupuesto propio: no compite con la API.
- **(contrato) `WP_ADMIN_PASSWORD` es obligatoria al instalar.** `setup.sh` ya no cae en `admin`
  (junto a `WP_ADMIN_USER=admin` por defecto dejaba credenciales públicas) y aborta con error si
  falta; `docker-compose.prod.yml` se niega a arrancar sin ella (`:?`). El `docker-compose.yml` de
  desarrollo sigue dando un valor local explícito. Si validas el compose de producción en tu CI,
  añade `WP_ADMIN_PASSWORD` a las variables ficticias.
- **La introspección de GraphQL falla cerrado.** Se apagaba solo si `WP_ENVIRONMENT_TYPE` estaba
  *definida* como `production`; sin la constante (WordPress asume `production`) quedaba activa. Ahora
  se pregunta a `wp_get_environment_type()`. Si usabas introspección en un entorno sin la constante
  (generación de tipos, herramientas de desarrollo), define `WP_ENVIRONMENT_TYPE` como `local` o
  `development`; `docker-compose.yml` ya lo hace (`local`).

- **`GET /api/store/products?include=` ya no expone productos sin publicar.** Esa rama consulta
  `wc/v3/products` con las credenciales del servidor, y WooCommerce devuelve por defecto productos de
  cualquier estado: un anónimo podía leer nombre, precio y descripción de un borrador, un pendiente o un
  privado pidiéndolo por id. Ahora pide `status=publish`. Además solo acepta ids enteros positivos (sin
  duplicados, máximo 100): antes `?include=abc` dejaba la lista vacía y un `include` vacío no filtra
  nada, así que devolvía los primeros 100 productos de cualquier estado. Sin ningún id válido responde una
  lista vacía sin consultar WooCommerce.

### Contrato de instancia (F2)

- **Nuevo: el código de tu instancia va en `backend/wp-content/mu-plugins/instance/`**, que el framework no toca nunca
  (solo versiona su README). El mu-plugin `hwe-instance-loader.php` carga sus `.php` de primer nivel en orden
  alfabético; un archivo roto se registra (`[hwe] instance-loader: …`) y no tumba el sitio. Si tu instancia ya tenía
  código mezclado con el del núcleo, muévelo ahí: así las próximas actualizaciones no generan conflictos. El `.gitignore`
  del framework ignora esa carpeta (salvo el README); en una instancia, borra esas dos líneas para versionar la tuya.
- **Nuevo grupo raíz `instance` en el schema del Control Center** (pestaña «Instancia», visible solo cuando tiene campos).
  Añade tus ajustes con el filtro `hwe_control_center_schema` **dentro de ese grupo**. Una clave raíz nueva se descarta y
  se registra, y un grupo del núcleo que un filtro elimine se restaura. Los campos `public` salen por
  `/wp-json/hwe/v1/config` en `instance.*`.
- **Nueva acción `hwe_control_center_saved($publicData, $rawPost)`**, que se dispara tras guardar y antes de revalidar.
  Sustituye a las acciones con nombre de instancia (`hwe_control_center_<cosa>_save`): `AdminPage` ya no lee ninguna clave
  del POST que no cuelgue del schema. Si tu código dependía de alguna, pasa a engancharse a esta (ver el README de
  `instance/`).
- **Nuevo filtro `hwe_revalidation_tags`** y `Revalidation::trigger($tag)`: WordPress solo envía tags registrados (formato
  `[a-z0-9._-]`, hasta 64 caracteres). La revalidación ya no se omite en silencio si falta `HWE_REVALIDATION_SECRET`: se
  registra.
- **Corregido: la config pública devolvía un marcador interno** (`"\u0000hwe_skip\u0000"`) en cualquier grupo raíz sin campos
  públicos; en la v1.0 era el caso de `backups`. Ahora esas claves se omiten. Si tu frontend leía `config.backups`, no tenía
  un valor útil; ya no existe.
- **Nuevo: módulos opcionales.** `instance.config.json` acepta `modules: [<id>…]` (`wp hwe setup` activa los listados y
  desactiva los demás del catálogo; sin la clave no toca ningún plugin). La config pública incluye `modules: { <id>:
  boolean }` calculado según si cada plugin está activo. En el frontend, `SiteConfig` gana `modules` (todo `false` por
  defecto) e `instance` (vacío en el núcleo): si construyes un `SiteConfig` literal en tus tests, añade ambas claves. El
  lector de banners devuelve vacío con el módulo apagado, aunque `banners.enabled` sea `true`: revisa que tu
  `instance.config.json` incluya `"banners"` si usas banners.

### Control Center (F3)

- **`wp hwe setup` ya no borra lo que el JSON no trae.** Antes, un JSON parcial saneaba las claves
  ausentes a vacío y `Storage::merge` las pisaba; ahora el setup trabaja en modo *sparse* y omite
  lo ausente. Si dependías del borrado (p. ej. para vaciar un campo), ponlo explícito en el JSON.
- **Nuevo filtro `hwe_control_center_field_types`** para registrar tipos de campo propios (pintar,
  sanear, persistencia `config`/`secret`/`external`). El filtro puede añadir ids, pero no
  sobrescribir ni eliminar los del núcleo; un tipo desconocido se pinta deshabilitado en vez de
  romper el panel.
- **El guardado ya no reemplaza toda la config (`merge`, no `setAll`)** y rechaza el formulario
  incompleto: si falta alguna pestaña de nivel superior con contenido, no guarda nada y avisa
  (antes la completaba con vacíos y la persistía). Un secreto guardado se muestra como
  «guardado» sin revelar su valor.
- **Campos reorganizados (revisa tu `instance.config.json`):** `brand.og_image` se mueve a
  `seo.og_image`; `social` (linkedin/wikipedia/wikidata) pasa de URLs a usuarios/slugs; las
  credenciales de Wompi se reorganizan por pasarela (`integrity_secret`, `events_secret`) y
  llega el grupo `avalpay`; `logo` y `organization_logo` usan el selector de medioteca;
  `currency` es un desplegable con el catálogo de WooCommerce; `retain_days` es numérico.
  Llegan `tagline_en`/`description_en`, `social.whatsapp`, `legal.phone`/`mobile`/`locations`,
  `ecommerce.checkout_login_required`/`free_shipping`, medios de pago (`gateway_enabled`,
  `whatsapp_enabled`, `cash_enabled`), integraciones de medición (GTM, Meta + CAPI, TikTok,
  HubSpot), campos de schema SEO/GEO (devoluciones, envío, FAQ por bloques) y opciones de
  backup (`keep_only_latest`, `exclude_thumbnails`, `include_config_export`). En el frontend,
  `SiteConfig` gana `payments`, `modules` e `instance` (ver `lib/config/types.ts`).
- **(contrato) `formatPrice` y `formatStoreAmount` exigen moneda y locale.**
  `formatPrice(precio, moneda, locale, decimales?)` y
  `formatStoreAmount(importe, minorUnit, moneda, locale)`. En servidor, la moneda sale de
  `getSiteConfig().ecommerce.currency` (o del `currency_code` de la Store API) y el locale de
  la ruta; en cliente, usa `useFormatPrice()` / `useFormatStoreAmount()` de
  `components/ui/currency-context` (el layout raíz monta `CurrencyProvider`). El importe se
  formatea en el idioma de la página (antes siempre en `es`) y con los decimales de
  WooCommerce: la config pública gana `ecommerce.price_decimals` (calculado; `null` sin Woo)
  y los importes de la Store API usan su `currency_minor_unit`. Ya no hay ninguna moneda con
  formato fijado en el código: una tienda sin decimales lo configura en WooCommerce.
- **La página de retorno del checkout mostraba el total dividido entre 100** (formateaba el
  `total` de WC REST, en unidades mayores, como si fuera un importe de la Store API).

- **Importar config (Backups) ya no puede borrar los secretos.** Antes, si los secretos del
  export no descifraban con la clave local, se sobrescribían y se «revertía» a vacío: importar
  un export de otro servidor dejaba sin credenciales de pago. Ahora se verifican antes de
  escribir nada y, si no descifran, los guardados quedan intactos. Además la config importada
  pasa por el saneado del schema (lo que el panel no aceptaría se descarta), se fusiona (lo que
  el export no trae se conserva) y sincroniza Woo y revalida como un guardado del panel.
- **`wp hwe setup` dispara `hwe_control_center_saved`** (con el JSON como `$rawPost`): la
  moneda, el checkout de invitados y el efectivo sembrados llegan a WooCommerce, y los módulos
  que escuchan la acción actúan también al sembrar. Revalida una sola vez, tras aplicar los
  módulos.

- **Campos traducibles a N idiomas.** `brand.tagline`, `brand.description`, `geo.faq` y
  `geo.faq_payments` dejan de tener una hermana `_en` fija: el schema los marca como
  `translatable` y genera `<campo>_<idioma>` para cada idioma del nuevo grupo `i18n.locales`
  (por defecto `en`, así que las claves `_en` ya guardadas siguen valiendo). **(contrato)**
  `pickLocalized(es, en, locale)` pasa a `pickLocalized(entity, campo, locale)`, y
  `SiteConfig` pierde las propiedades `_en` explícitas (tipadas ahora como `Translations<…>`).

### Núcleo de WordPress (F4)

- **Se retira `woocommerce-shipping-config.php`, y con él los campos del grupo `shipping` del
  Control Center** (`zone_name`, `flat_rate_cost`, `free_above`, `flat_label`, `free_label`):
  dejaron de aplicarse a WooCommerce y un campo que no hace nada engaña al editor. El grupo
  queda **reservado al módulo `shipping`**, que añadirá los suyos (sin ellos, la pestaña «Envío»
  no se pinta). Mientras tanto, configura las tarifas en WooCommerce → Ajustes → Envío; la regla
  de envío gratis sigue en `ecommerce.free_shipping`. Quita la clave `shipping` de tu
  `instance.config.json` (se ignora) y no llames a `hwe_shipping_config()`.
- **Correo transaccional de marca a N idiomas.** `woocommerce-email-branding.php` se retira:
  lo sustituyen `hwe-email-chrome.php` (marco, colores y fuentes del Control Center, texto por
  idioma con el filtro `hwe_email_copy` y enlaces al frontend con prefijo de idioma) y las
  plantillas de `themes/hwe-headless-base/woocommerce/emails/`. Los asuntos y encabezados de
  WooCommerce salen del diccionario en el idioma de la tienda (`brand.locale`) salvo que el
  admin haya escrito los suyos; el «contenido adicional» por defecto se vacía. Los enlaces de los
  correos de pedido apuntan a `/account`, `/account/orders/<id>` y `/reset-password` del
  frontend (antes, a páginas de WordPress que en headless no existen). Si tu frontend usa otras
  rutas, cambia las plantillas en tu tema o filtra los textos.
- **(contrato) Correos de acceso en el idioma del visitante.** `hwe/v1/auth/forgot-password`
  acepta `locale` y `reset_url` (mismo allowlist de orígenes que `frontend_url`) y
  `send-verification` acepta `locale`; los correos son HTML de marca. En el BFF,
  `/api/auth/{register,forgot-password,resend-verification}` aceptan `locale` en el cuerpo.
- **El registro ya no manda al cliente el correo nativo «Login Details»** (texto plano con un
  enlace a wp-login.php); el aviso al admin se conserva.
- **El botón «Enviar email de prueba» del Control Center enviaba el formulario de
  configuración** (estaba anidado dentro de él). Ahora va en su propio formulario, deja elegir
  cualquier plantilla (pedido de ejemplo en memoria o el último real) y tiene vista previa.
- **Restablecer contraseña no funcionaba.** La página pasaba la clave del enlace en la prop
  `key` del formulario, que React se reserva: se enviaba `key: undefined`. Ahora es
  `resetKey`. Si tu frontend reutiliza `ResetPasswordForm`, cambia la prop.
- **(contrato) Verificar el email ya no exige sesión.** `POST /api/auth/verify-email` y
  `hwe/v1/auth/verify-email` identifican al usuario por el token (64 hex; otro formato es 422);
  reabrir un enlace ya usado responde 200 con `already_verified`. La página quita el token de la
  URL antes de que lo vean las analíticas y tiene `noindex`.
- **Login y registro por teléfono, apagados por defecto** (`auth.phone_login_enabled`, nuevo
  grupo `auth` del Control Center con `phone_default_dial_code`). Con el flag, el «usuario» del
  login puede ser el teléfono E.164 de la cuenta y el registro acepta `phone`; el teléfono es el
  `billing_phone` y es único. Endpoints internos nuevos (`hwe/v1/auth/{phone-available,
  resolve-login,attach-profile}`), solo con el secreto interno y el flag.
- **El registro pide confirmar la contraseña** (componente `PasswordField`, compartido con
  restablecer y cambiar contraseña).
- **Seguridad crítica: el webhook de la pasarela de pruebas `noop` marcaba pedidos pagados en
  cualquier entorno.** Firmaba con un secreto público (`noop-sandbox-secret`) y se atendía
  siempre. Ahora solo existe si `noop` es la pasarela activa; en producción sin pasarela
  decidida no hay ninguna (antes, `noop` por defecto). Actualiza ya.
- **(contrato) Pasarela y credenciales desde el Control Center** (`hwe/v1/payments/credentials`,
  caché en memoria del proceso; `PAYMENT_PROVIDER` del entorno solo como anulación). Wompi y Aval
  Pay de punta a punta; `PaymentProvider` exige `isSandbox()`; el registro es asíncrono
  (`getActiveProvider()`). Aval Pay toma referencia, estado e importe de la consulta de la
  sesión (la referencia de la notificación no va firmada); Wompi exige que la firma cubra id,
  estado e importe y, como la referencia tampoco va firmada, consulta la transacción a su API
  (`GET /v1/transactions/{id}`; el BFF necesita salida a `production.wompi.co` o
  `sandbox.wompi.co`) y toma la referencia de esa respuesta. Un fallo a medias del webhook ya no deja el evento marcado como duplicado.
- **`POST /api/store/checkout` solo acepta los tres medios del checkout** (`hwe_offline`,
  `hwe_whatsapp_link`, `cod`), cada uno si está activo en Control Center → Pasarelas de pago;
  cualquier otro `payment_method` responde 422 (antes se reenviaba tal cual a la Store API: se
  podía crear un pedido con transferencia o con efectivo apagado). Un frontend propio debe mandar
  el gateway que corresponde a `enabledPaymentChoices()`. Con link por WhatsApp el pedido queda
  `on-hold`.
- **`POST /api/payments/create` responde 409** si el pedido no es de pago en línea
  (`hwe_offline`) o el pago en línea está apagado: ya no se puede iniciar un cobro en la pasarela
  para un pedido de efectivo o de WhatsApp.
- **`CheckoutForm` recibe `paymentChoices` y `gatewaySandbox`** (la página los calcula en el
  servidor). Si tu instancia sustituyó el formulario, mantén el mismo contrato: elegir medio,
  enviar su gateway y avisar del modo de pruebas. Los textos nuevos están en `checkout.*`.
- **`POST /api/store/checkout` respeta `ecommerce.checkout_login_required`** (por defecto,
  encendido): sin sesión responde 401. Antes aceptaba invitados sin mirar el flag, pero el
  cliente no podía pagar (el cobro exigía sesión). Con el flag apagado la compra de invitado
  funciona de punta a punta: cookie httpOnly `hwe_guest_order` con la `order_key`, que autoriza
  `/api/payments/{create,return}` y `/checkout/return`. Si tu instancia tenía un checkout de
  invitado «a medias», enciende o apaga el flag según lo que quieras.
- **El pedido de invitado se liga a la cuenta al abrir sesión** si el correo coincide
  (`login`, `verify-2fa`, `register`). Riesgo residual conocido: en un dispositivo compartido,
  quien registre una cuenta con el correo de un pedido de invitado reciente (cookie de 7 días)
  lo recibirá en «Mis pedidos»; el correo de la cuenta nueva no está verificado aún.
- **El carrito va ligado a la cuenta** (el JWT se reenvía a la Store API): al iniciar sesión
  prevalece el carrito de la cuenta y el del navegador se descarta; `logout-all` lo vacía.
  `GET /api/store/cart` quita o reduce las líneas sin existencias.
- **Checkout: guard de envío y medios frente a Woo.** Un carrito que necesita envío y no tiene
  tarifa responde 422 (antes se creaba con envío 0). Efectivo o WhatsApp que Woo no ofrece para
  el carrito: 422; el pago en línea cae a otro medio de cobro, nunca a efectivo. El rate-limit
  del checkout es estricto (cae a memoria si Redis no responde).
- **Errores de WooCommerce como texto plano** en `handleApiError` (entidades HTML decodificadas,
  sin etiquetas).
- **`/checkout/return`** acepta al invitado con su credencial, no se indexa, repinta cuando el
  webhook confirma el pago y ofrece «Pagar ahora»; el formulario del checkout ya no muestra el
  resultado en línea: siempre termina ahí (`CheckoutForm` recibe `customer`, `guest` y
  `defaultCountry`; ver `docs/FRONTEND_CONNECT.md`). Si tu instancia sustituyó esas vistas,
  conserva el contrato.
- **Los tests `E2E_FULL` mandan `payment_method: "hwe_offline"`** y leen `csrfToken` (antes
  `noop` y `token`: el spec estaba roto).
- **Nuevo módulo `site-reviews`** (plugin regular `hwe-site-reviews`, ver su `README.md` y
  `MANUAL.md`): el cliente califica su pedido completado (una vez, solo el dueño). Activa el
  módulo con `modules: ["site-reviews", …]` en `instance.config.json` o desde Plugins. Con el
  módulo apagado, `POST /api/store/orders/[id]/review` responde 404 y la cuenta no ofrece
  calificar. Su tag ISR `site-reviews` lo admite `/api/revalidate`.
- **Las reseñas de producto exigen una compra completada y salen publicadas.** Antes
  `POST /api/store/reviews/[productId]` aceptaba a cualquier cliente con sesión y las dejaba en
  moderación (`hold`). Ahora: 403 sin compra, 409 `not_received` con el pedido aún en
  preparación («Recibí mi producto»), 409 si ya reseñó, y se crean `approved` + `verified` (la
  compra es el filtro). Si tu instancia modera, cambia `status` a `hold` en la ruta y en
  `lib/reviews/publish-product-reviews.ts`. `GET` de la misma ruta devuelve la elegibilidad
  (caché por usuario y producto en Redis, 3 min, fail-open).
- **Cuenta:** historial con enlace a cada pedido y estado traducido; en el detalle, «Volver a
  pedir», «Recibí mi pedido», «Calificar pedido», «Pagar ahora» y ayuda por WhatsApp
  (`social.whatsapp`). Textos nuevos en `account.*` y `products.review*`. `getCustomerOrders`
  pagina (`page`, `perPage`) y ordena los más recientes primero.
- **Claves de i18n nuevas** en `account` (`orderActions`, `orderStatus`, `orderReview`,
  `orderSupport`) y `products` (`reviewLogin`, `reviewNotPurchased`…). `products.reviewSubmitted`
  cambia de texto (ya no dice «pendiente de moderación»).
- **`.gitignore` versiona los plugins de módulo** (`hwe-<id>/` de `Modules::CORE_IDS`); los de
  una instancia siguen siendo `hwe-instance-*`.
- **Accesibilidad:** el título «Mi cuenta» del layout de la cuenta pasa de `text-gray-400` a
  `text-gray-500` (contraste AA).
- **Nuevo módulo `coupon-rules`** (plugin regular `hwe-coupon-rules`, con `README.md` y
  `MANUAL.md`): fecha de inicio y caducidad **inclusiva**, primera compra, «requiere sesión»,
  alcance y cupones públicos. **La caducidad inclusiva afecta a todos los cupones del sitio**
  mientras el plugin esté activo (antes, «caduca el 27» dejaba de valer a las 00:00 del 27).
  Tag ISR `coupons` (admitido por `/api/revalidate`).
- **`POST /api/store/coupons` usaba `cart/coupons`**, cuya respuesta es el cupón y no el carrito:
  nada más aplicar uno, el carrito quedaba roto en pantalla. Ahora usa `cart/apply-coupon` y
  `cart/remove-coupon`. Con `ecommerce.coupons_enabled` apagado, aplicar responde 403 (quitar
  sigue permitido). Un frontend propio que llamara directo a la Store API no cambia.
- **`completeStoreCart` añade `couponRef`** a las líneas (una consulta de catálogo, en caché de
  5 min) solo con el módulo y los cupones activos.
- **Textos nuevos** `coupons.*` y `cart.offers.*` (i18n). La ficha, la categoría, el carrito y
  el checkout muestran los avisos y «Cupones disponibles» solo con el módulo y `coupons_enabled`.
- **Pruebas:** `backend/patchwork.json` hace redefinible `time()`; el stub del CI sirve un cupón
  público y los pedidos del cliente de prueba.
- **Analítica por `config.integrations`.** Los servicios (GA4, GTM, Plausible, Meta Pixel y
  Conversions API, TikTok, HubSpot) se configuran en Control Center → Integraciones y cargan tras
  «Aceptar». **Se retiran `NEXT_PUBLIC_ANALYTICS_PROVIDER`, `NEXT_PUBLIC_GA_ID`,
  `NEXT_PUBLIC_PLAUSIBLE_DOMAIN` y `NEXT_PUBLIC_PLAUSIBLE_HOST`**: pasa `analytics_provider` y
  `analytics_id` (el `G-…` o el dominio de Plausible) al panel. Quedan `PLAUSIBLE_HOST` (script
  autoalojado) y `CSP_ANALYTICS_PROVIDERS` (estrecha la CSP; por defecto autoriza todos los
  proveedores).
- **`trackEvent` cambia de módulo y de firma:** ahora es
  `import { trackEvent } from "@/components/analytics/track-event"` y recibe un evento de
  e-commerce con la forma de GA4 (`trackEvent("purchase", purchaseParams(...))`); antes
  `trackEvent(nombre, props, revenue)` desde `analytics-provider`. `PurchaseTracker` recibe
  `params` en vez de `orderId`/`amount`/`currency`. `AnalyticsProvider` requiere la prop `config`.
- **La compra solo se mide si el pedido está pagado EN LÍNEA** y sale también desde el servidor
  (Conversions API de Meta) tras el webhook verificado. El checkout guarda el contexto de
  medición en el pedido (`tracking` en `POST /api/store/checkout`; metas `_hwe_tracking_*`).
- **Todo `<form>` lleva `data-hs-do-not-collect`** (HubSpot recoge formularios que no son suyos
  si el portal lo tiene activo); el de contacto no. Un test lo exige a los formularios nuevos.
- **El banner nombra a los terceros configurados** (`consent.message` pasa a ICU con `kind`,
  `providers` y un enlace a `/legal/cookies`). Sin servicios configurados ya no se pide nada.
- **No se porta `content-category`** (la línea de negocio del producto es de cada instancia):
  `item_category` es opcional en `AnalyticsItem` y la rellena quien arma los parámetros.
- **SEO por entidad unificado (`hwe-seo/fields.php`).** Entradas, páginas, productos y
  categorías comparten caja, límites (título 60, descripción 160), contador y columna
  «SEO». Los campos del formulario de la entrada pasan de `hwe_seo_title`/`hwe_seo_description`
  a `hwe_post_seo_title`/`hwe_post_seo_description` (solo afecta a quien enviara ese
  formulario a mano). Las metas (`_hwe_seo_title`, `_hwe_seo_description`) no cambian.
- **`graphql-protection.php` ya no declara el filtro `graphql_cache_active`** (era código
  muerto: lo lee wp-graphql-smart-cache, que no se instala, y el BFF consulta por POST) y
  `setup.sh` deja de escribir la opción `graphql_cache_section`. Las consultas rechazadas se
  registran con el prefijo `[hwe] graphql:` (antes `[HWE GraphQL]`) y una sola vez por resultado.
- **Las pasarelas `hwe_offline` y `hwe_whatsapp_link` siempre están disponibles en la Store
  API**: son con las que el BFF crea el pedido. En producción, wp-admin avisa si COD o BACS
  siguen activos (salvo el efectivo activado desde el Control Center).
- **Panel en su propio host (`siteurl` ≠ `home`):** la API REST de wp-admin y las
  redirecciones de las acciones del panel se quedan en el host del panel. La prueba de SMTP
  vuelve a `admin.php?page=hwe-config`. Los fallos de envío se registran como `[hwe] smtp:`.

- **Nuevo módulo `consent-log`** (plugin regular `hwe-consent-log`, con `README.md` y
  `MANUAL.md`): registro de cada decisión del banner como prueba (tabla `wp_hwe_consent_log`,
  IP truncada, texto enseñado por hash, versión de la política), medición anónima de la respuesta
  al banner (Redis del BFF), historial en el perfil del usuario, exportador y eliminador de datos
  personales de WordPress y purga por años (Control Center → Integraciones). Pantalla: Ajustes →
  «Consentimientos de cookies». Rutas del BFF: `POST /api/consent`, `/api/consent-stats` (ver
  `FRONTEND_CONNECT.md`); apagado, ambas responden 404.
- **El valor de `localStorage["cookie-consent"]` pasa de cadena a JSON** y sube la generación a 2:
  **todos los visitantes verán el banner otra vez** al actualizar (la cadena suelta de la v1 se
  descarta, no se migra: no había comprobante ni alcance que conservar). Una instancia con su
  propio banner debe leer/escribir con `consent-storage.ts`, no con la cadena.
- **«Aceptar» cubre los servicios que el banner nombraba.** Añadir un servicio en Control Center
  repregunta sin subir la generación; quitar uno no.
- **`hasValidInternalSecret`** (`lib/security/internal-secret.ts`): comparación en tiempo
  constante del `X-HWE-Internal-Secret` para las rutas del BFF que solo atiende WordPress
  (`/api/consent-stats` GET). Quien comparaba el secreto a mano debe usarla.
- **Nueva cookie `hwe_consent`** (httpOnly, 400 días): el comprobante del dispositivo. Solo con el
  módulo; entra en la política de cookies de la instancia como cookie técnica de prueba.
- **Riesgo residual documentado:** el comprobante se vincula a la cuenta al iniciar sesión; en un
  dispositivo compartido, un comprobante ya ligado a otra cuenta **no** se reasigna (queda en la
  primera), de modo que las decisiones de una persona no se atribuyen a otra.

- **SEO/GEO completo.** `lib/seo/` gana `title`, `meta-description`, `opengraph`, `page-metadata`,
  `breadcrumbs`, `listing`, `safe-json-ld` y `og-static`; `jsonld` suma `Article`/`BlogPosting`,
  `CollectionPage`, `LocalBusiness` por sede, `VideoObject`, `Service` y el fundador como entidad
  del `@graph`. **Rompe:** `buildSiteGraph(config, locale, options?)` exige el idioma;
  `buildPersonJsonLd(config)` desaparece (usa `buildFounderPageJsonLd(config, pageUrl)`);
  `renderOgCard(config, locale)` exige el idioma; `alternatesFor`/`hreflangLanguages` aceptan
  `{ locales }` (idiomas con traducción real); `localizedPath("/", "en")` es `/en`, no `/en/`.
- **El layout raíz ya no declara `alternates`.** Antes toda página sin canónica propia (las privadas,
  los legales, la 404) salía con la de la home. La home la declara ahora ella misma. Una página
  propia de la instancia que dependiera de la heredada debe usar `pageMetadata`/`alternatesFor`.
- **Sitemap segmentado:** `app/sitemap.ts` desaparece. `/sitemap.xml` es un índice y los ficheros
  están en `/sitemap/{paginas,catalogo,blog}.xml`. Sin `lastmod` inventado (solo con fecha real) y
  vacío con la config degradada. Vuelve a dar de alta `/sitemap.xml` en Search Console si lo
  habías dado de alta por segmentos propios.
- **`/robots.txt`:** el `Content-Signal` usa `ai-input` (la señal `ai-retrieval` que emitía la v1 no
  existe en el borrador y un parser puede descartar la línea). Permite `/api/og` y `/api/icon`.
- **`/llms.txt` por idioma** (`/en/llms.txt`); 404 con la config degradada. Namespace `llms.*`
  nuevo en i18n.
- **Config:** campo nuevo `seo.business_type` (tipo schema.org de las sedes; `LocalBusiness` por
  defecto). `fetchRemoteConfig` pasa a 3 intentos con plazo (`CONFIG_TIMEOUT_MS`, 5 s) y devuelve
  una config marcada (`isFallbackSiteConfig`) si WordPress no responde.
- **Seguridad:** el JSON-LD de la FAQ (texto del CMS) se serializaba con `JSON.stringify` y un
  `</script>` en una respuesta cerraba el bloque; ahora todo JSON-LD pasa por `safeJsonLd` y un
  test lo impone.
- **Vistas privadas** declaran `noindex` por sí mismas (cuenta, carrito, checkout, login,
  registro, recuperación y verificación), no solo por `Disallow`. Las vistas derivadas de un listado
  (`?search=`, `?category=`, `?after=`…) van `noindex, follow` y sin `alternates`.
- **Tarjetas sociales estáticas (opcional):** `npm run og:generate` escribe `public/og/*.png` y
  `src/instance/og-cards.json`; `src/instance/registry.ts` añade `ogCards`. Sin ellas, la tarjeta
  dinámica de marca.

- **Blog:** `getPosts` acepta `tag`, `author`, `category` y `search`; `getPostSlugs` recorre todas
  las páginas (antes solo las 100 primeras); `getPostBySlug(slug, locale)`; nuevos
  `GET /api/blog/posts` y las vistas `/blog/archive` y `/blog/category/[slug]`. Las consultas de
  entradas piden ahora `tags`, `categories`, `author.slug`, `dateGmt` y `modifiedGmt`. La
  paginación por «Cargar más» (`?after=`) del listado pasa a scroll infinito; `?after=` sigue
  funcionando (`noindex`). `PostCard` ya no es un `<a>` que envuelve la tarjeta: el título es el
  enlace estirado y la categoría, el autor y las etiquetas son enlaces propios.
- **Marcador de recomendación en el cuerpo:** `<!-- hwe-rec type="product|post" slug="…" -->`.
- **La caja SEO del editor (`seoTitle`, `seoDescription`) llega por fin al `<title>` y a la meta
  description** de fichas, categorías de producto y entradas: la query ya la pedía pero la
  normalización la descartaba. Si tu instancia tenía escritos títulos en esa caja, cambian en la
  web al actualizar.
- **`i18n/navigation` exporta `permanentRedirect`.**

- **El cliente GraphQL tiene plazo y reintentos.** Cada intento corta a los 10 s
  (`GRAPHQL_TIMEOUT_MS`) y se reintenta hasta 3 veces un fallo de red, un plazo vencido o un 5xx;
  una mutation no se reintenta. Nuevo `kind: "timeout"` en `GraphQLClientError`. Un código que
  distinguía `network` de otros fallos debe contemplar `timeout`.
- **`brand.icon_url`** (calculado en el backend, no almacenado): el icono del sitio de WordPress.
  El favicon, el `apple-touch-icon` y los iconos de la PWA lo usan si se puede servir (mismo
  origen de WordPress, imagen raster de menos de 1 MB) y, si no, el generado desde la marca.
- **`CmsImage`** (`components/ui/cms-image.tsx`) es la vía de las imágenes del CMS: reescribe la
  URL de medios al origen interno (`WORDPRESS_INTERNAL_API_URL`) para que el optimizador de
  `next/image` la alcance dentro de Docker, y sirve una variante móvil como UN `<picture>`. El
  origen interno es de servidor: en un Client Component la URL se deja tal cual. La reescritura
  solo toca medios del WordPress propio (antes, cualquier host con una ruta de uploads se
  desviaba a la red interna). `images.qualities` pasa a `[75, 90]` y se autoriza el origen
  interno en `remotePatterns`.
- **`PRERENDER_LONG_TAIL=none`** deja fichas y entradas para ISR bajo demanda. El defecto
  (`all`) conserva el comportamiento anterior.
- **`?return=` en login y registro** vuelve a la ruta de origen (solo rutas internas; se rechazan
  URLs absolutas, `//`, `\\`, esquemas, `/api` y cualquier carácter de control: un tabulador
  dentro de la ruta se reconstruye como protocolo relativo en el navegador). El checkout sin
  sesión y la invitación de «gracias» lo usan. `next-intl`: `permanentRedirect` se exporta de
  `@/i18n/navigation`.
- **Mensajes de i18n:** el cliente recibe solo los namespaces que usan los Client Components
  (`lib/i18n/client-messages.ts`, con un test que lo impone). Un Client Component nuevo que lea
  un namespace nuevo debe añadirlo a `CLIENT_NAMESPACES`; los fallos de next-intl se registran
  (`i18n.message_error`).
- **Nuevo:** `lib/http/fetch-retry` (lecturas del CMS con reintentos; lo usan los banners),
  `lib/youtube`, `lib/validation/email`, `lib/prerender-budget`,
  `scripts/static-generation-options.mjs`, `lib/wordpress/media`.

### Traducción de contenido (F5)

- **Nuevo mu-plugin `hwe-content-i18n`** sustituye a `hwe-content-translation`,
  `hwe-slug-translation`, `hwe-category-translation`, `hwe-tag-translation` y
  `hwe-blog-category-translation` de las instancias derivadas del framework v1: **si tu instancia
  tiene esos cinco archivos, bórralos** de `mu-plugins/` al actualizar (el núcleo v1 no los
  incluía: un clon sin ellos no tiene nada que borrar). Las metas (`_hwe_title_en`, `_hwe_slug_en`, `_hwe_name_en`…) son
  las mismas: no hay migración de datos.
- **(contrato) Nombres de GraphQL.** Los campos por idioma (`titleEn`, `excerptEn`, `contentEn`,
  `seoTitleEn`, `seoDescriptionEn`, `nameEn`, `shortDescriptionEn`, `descriptionEn`, `slugEn`)
  desaparecen. Pasan a `translation(locale: "en") { title excerpt content seoTitle seoDescription
  name shortDescription description slug }` en cada tipo, con los mismos valores y null cuando no hay
  traducción. `RootQuery.hweSlugFromEn(postType, slugEn)` pasa a
  `hweSlugFrom(postType, locale, slug)`, que además acepta una taxonomía (`product_cat`). Las queries
  del frontend llevan marcadores `# @translation` (`lib/i18n/translation.ts`).
- **(contrato) Firmas del frontend.** `getProducts`, `getProductBySlug`, `getCategory`,
  `getCategories`, `getProductsByIds`/`BySlugs`, `getBlogCategories` y `getPostsIndex` reciben el
  idioma; `getProductSlugs()` se sustituye por `getProductUrls()` (slug por idioma y en cuáles
  existe) y `getPostSlugs()` devuelve además `slugs` y `locales`. Los enlaces a fichas pasan por
  `productHref`/`categoryHref`/`blogPostHref`. El navegador manda `X-HWE-Locale` al BFF.
- **El idioma sale de `i18n.locales`** (Control Center, sembrado por `wp hwe setup` desde
  `instance.config.json`) y debe coincidir con `frontend/src/i18n/routing.ts`; con un solo idioma el
  plugin no registra cajas ni campos de GraphQL.
- **El slug traducido es único entre idiomas**: no puede coincidir con el slug nativo de otra ficha
  del mismo tipo ni con el slug traducido (en cualquier idioma) de otra. Los datos que ya lo
  incumplan no se tocan; solo se rechaza el siguiente guardado.
- **Slug de categorías y etiquetas del blog: no se traduce** (como antes). El de las categorías de
  producto sí.
- **Se guarda con `wp_slash`.** El SEO por entidad (`_hwe_seo_title`, `_hwe_seo_description`) y las
  traducciones de términos perdían una `\` escrita a mano en cada guardado, porque `update_*_meta`
  hace `wp_unslash` del valor.
- **El tag `products` se acepta en `POST /api/revalidate` con la firma HWE**: guardar la traducción de
  una categoría de producto no dispara el webhook de WooCommerce, así que WordPress lo pide por esta
  vía. El plugin lo registra en `hwe_revalidation_tags`.

### Paquetes por país (F5)

- **Nuevo mu-plugin `hwe-geo`** (`GET /wp-json/hwe/v1/geo`, tag ISR `geo`, filtro `hwe_geo_packs`)
  con los paquetes `CO` y `generic`. Las instancias derivadas que traían tablas de un país en
  `lib/geo/*` las pasan a un paquete (`hwe_geo_packs`) y borran esos archivos.
- **(contrato) `checkout` y `customer` validan la dirección.** Con un paquete de lista cerrada
  (`CO`), `POST /api/store/checkout` y `PUT /api/store/customer` responden 422 si falta el
  departamento y no lo fija la ciudad, si no existe o si no corresponde a la ciudad; antes pasaba
  cualquier texto y WooCommerce lo rechazaba después. El `state` se envía como código (`CO-ANT`).
  El formulario del checkout ahora pinta el campo `state` y manda `billing_address.state`: un
  frontend propio debe hacer lo mismo. Con el paquete genérico nada cambia (texto libre).
- **(contrato) Libreta de direcciones.** `addressSchema` y `addressUpdateSchema` desaparecen de
  `lib/validation/address`: se usan `buildAddressSchema(pack)` y `buildAddressUpdateSchema(pack)`. El
  país por defecto ya no es `ES` fijo sino el de la tienda (con el paquete genérico, el país es
  obligatorio).
- **(contrato) Firmas.** `CheckoutCustomerSeed` lleva `state`; `CheckoutForm` y `AddressManager`
  reciben `geoPack` (opcional: sin él, texto libre). El teléfono de la dirección se normaliza a E.164
  con el prefijo del paquete.
- **Decisión que diverge de la instancia de origen:** allí un departamento irreconocible caía en
  silencio a `CO-CUN` (Cundinamarca) y el de la tabla de ciudades pisaba el escrito. Aquí no se
  inventa nada: un valor inválido o incoherente es un error del campo.

### Módulo `customer-identity` (F5)

- **Nuevo plugin `hwe-customer-identity`** (módulo `customer-identity`, desde el mu-plugin de las
  instancias derivadas del framework v1): si tu instancia tenía `hwe-customer-identity.php` en
  `mu-plugins/`, **bórralo** y activa el plugin (`wp hwe setup` con `modules`). Las metas
  (`billing_document_type`, `billing_document`, `hwe_terms_accepted_at`, `_hwe_document_*`) son las
  mismas: no hay migración de datos.
- **(contrato) Los tipos de documento salen del paquete de país** (`documentTypes` de `hwe-geo`),
  no de una lista fija `CC/CE/PP/NIT`: `DOCUMENT_TYPES`, `isDocumentType` y el tipo `DocumentType`
  de `lib/validation/identity` desaparecen (el tipo es ahora un `string`, el código del paquete).
  Un país sin tipos de documento no pide documento. Para otro país, añade un paquete con
  `hwe_geo_packs`.
- **(contrato) Firmas.** `CheckoutCustomerSeed` lleva `identity`; `CheckoutForm` y `RegisterForm`
  reciben `identity?: { documentTypes }` y `ProfileForm` `identity?: { documentTypes, stored }`
  (omitido = el módulo está apagado). `resolveCheckoutIdentity` recibe la política
  (`identityPolicy`).
- **(contrato) Cuerpos.** `POST /api/store/checkout` y `POST /api/auth/register` aceptan `identity`
  (`{ documentType, documentNumber }`) y `terms_accepted`; `PUT /api/store/customer`, `identity`.
  Con el módulo encendido y un paquete con documentos, el checkout y el registro **los exigen**
  (422). `tracking`, `identity` y `terms_accepted` dejan de reenviarse a la Store API.
- **`/api/auth/register` consulta ahora `getSiteConfig()` siempre** (antes solo con teléfono), para
  saber si el módulo está encendido; el paquete de país solo se lee con el módulo encendido.

### Módulo `shipping` (F5)

- **Nuevo plugin `hwe-shipping`** (módulo `shipping`) sustituye al mu-plugin de tarifa plana y umbral
  global de las instancias derivadas del framework v1 (`woocommerce-shipping-config.php`: **bórralo** y
  activa el plugin con `modules`). Los CPT (`hwe_shipping_rate`, `hwe_shipping_method`) son los mismos,
  pero **el modelo de tarifas por ciudad cambió y no se migra** (plugin 2.0.0): cada ciudad tiene un tipo
  (`fixed` o `distance`) y sus importes viven en opciones de entrega repetibles (metas `_hwe_shipping_city_*`);
  la casilla de envío gratis pasa de la ciudad a cada opción. Una ciudad guardada con el modelo anterior
  (sin tipo) no produce tarifa y un aviso de wp-admin la lista para reconfigurarla. La tarifa la produce
  el método de envío `hwe_city_rate` de la zona de reserva, que sustituye al filtro `applyCityRate`.
- **(contrato) El país base es `ecommerce.country`** (Control Center), no el de WooCommerce → Ajustes →
  General: las tarifas por ciudad y el envío gratis solo valen para destinos de ese país.
- **(contrato) El alcance del envío gratis** (`GET /free-shipping/scope`) ya no trae `name_en` / `slug_en`:
  trae `translations: { <idioma>: { name, slug } }` para todos los idiomas secundarios del sitio.
  `normalizeFreeShippingScope` acepta cualquier idioma y las categorías enlazan con `categoryHref`
  (`/categories/<slug>`), no con una ruta fija.
- **Zona de reserva nueva:** el módulo crea y mantiene una zona de WooCommerce que cubre el país con el
  método `hwe_city_rate` (Control Center → Envío: `reserve_enabled`, `reserve_name`, `reserve_cost`), que
  produce tanto las tarifas por ciudad como la de reserva. Sustituye al script de la instancia que sembraba
  esa zona. La zona existe siempre con el módulo activo (`reserve_enabled` solo decide si las ciudades sin
  configurar reciben la tarifa de reserva) y se sincroniza al activar el plugin y al guardar el Control
  Center: **tras actualizar un sitio que ya tenía la zona con un `flat_rate`, guarda el Control Center una
  vez** (o reactiva el plugin) para que el método de la zona pase a `hwe_city_rate`. Si ya tienes otra
  zona que cubre el país, WooCommerce usa la primera por orden: ordénalas o añade a la tuya el método
  «Envío por ciudad», que no depende de en qué zona esté.
- **(contrato) Firmas.** `CheckoutForm` recibe `shipping?: { methods }` (omitido = módulo apagado);
  `syncAuthenticatedCart(authToken, userId?)`; `getCartRequestAuth` ya devolvía `userId`;
  `useCart().setShippingDestination`; `StoreCart` gana `shipping_address` y `extensions`.
- **(contrato) Cuerpos.** `POST /api/store/checkout` acepta `shipping_method_ids`. Nuevas rutas
  `PUT /api/store/shipping/destination` y `GET /api/store/free-shipping/scope` (404 con el módulo
  apagado). Una división que el paquete no reconoce en el destino es un 422; antes la instancia de
  origen caía en silencio a una por defecto.
- **Sin `getShippingCities`:** las ciudades salen del paquete de país.

### Módulo `banners` (F5)

- **Se adopta el modelo tipo × locación** de las instancias derivadas del framework v1 y se retira `Placements`:
  las posiciones `hero` / `middle` / `bottom` desaparecen. Un banner ya no tiene `_hwe_banner_placement`:
  tiene **tipo** (`carousel`, `band`, `allies`, `page_hero`, `landing`) y **locación** (`home` por
  defecto). Si tenías banners del plugin v1 (`hero` → `carousel`, `middle` → `band`), vuelve a crearlos
  eligiendo el tipo; el plugin de v1 no llegó a publicarse, así que no hay migración automática.
- **(contrato) Filtros.** `hwe_banners_placements` desaparece. Nuevos: `hwe_banners_banner_types`,
  `hwe_banners_locations`, `hwe_banners_slide_types`, `hwe_banners_size_guide`,
  `hwe_banners_field_hints`. `hwe_banners_secondary_locales` desaparece: los idiomas de las
  traducciones son los secundarios del sitio (`i18n.locales`, vía `hwe-content-i18n`), N idiomas en
  vez de uno.
- **(breaking) `mandala_presets` → `decor_presets`.** El filtro `hwe_banners_mandala_presets` pasa a
  `hwe_banners_decor_presets`, y en el frontend los presets se declaran en
  `InstanceRegistry.decorPresets` (clave → `{ src, invert? }`) en lugar de una tabla en el núcleo. Las
  **claves** deben coincidir en los dos lados (test de paridad). El JSON del slide pasa de `mandalaMode`
  / `mandalaSvg` / `mandalaPreset` a `decorMode` / `decorSvg` / `decorPreset`, y las etiquetas del admin
  a «visual decorativo».
- **Sin migración de datos:** los slides guardados con `mandala_mode` / `mandala_preset` /
  `mandala_svg` se leen con las claves nuevas (`LegacySlide`) y se reescriben al guardar el banner.
- **(contrato) Lector.** `getBannerPlacement(placement, locale)` desaparece: `getBanner(type, location,
  locale, { enabled })`, `getBanners(locale, location)`, `getPageHeroSlide` y `getLandingHeroSlide`. La
  API REST cambia a `GET /banners[/{type}]?location=&lang=` (un tipo inexistente es 404). `BannerSlide`
  gana `imageAlt`, `cta2`, `cta2Href`, `bannerType`, `location`, `type`, `decor*`, `showCopy`; pierde
  `placement`. La home usa `getBanner("carousel", "home", …)`.
- **Un slide se descarta solo si no tiene nada que pintar** (sin imagen, sin visual decorativo y sin copy),
  en el plugin y en el normalizador; un slide con titular y botones se sirve aunque aún no tenga foto
  (el carrusel del starter lo filtra: pinta fotos).
- **Revalidación por el núcleo** (`Revalidation::trigger('banners')`): ya no hay un POST firmado propio
  del plugin.
- Nuevo: página **Banners → Ayuda** con las medidas, `MANUAL.md` para editores y vistas «Landings» en el
  listado.

### Módulo `product-landing` (F5)

- **El plugin `hwe-product-landing` es ahora un módulo** (`product-landing`): se activa con `modules` en
  `instance.config.json` y el frontend lo sabe por `config.modules['product-landing']`. Apagado, el
  plugin no registra `Product.landing` y el frontend no lo consulta ni pinta nada.
- **(breaking) Los campos `*En` desaparecen del GraphQL.** `heroSubtitleEn`, `nameEn`, `titleEn`… se
  sustituyen por `ProductLanding.translation(locale: String!)` y, en cada fila de las listas
  (`components`, `qualities`, `adviceItems`), `translation(locale: String!)`: devuelven los campos
  traducibles en ese idioma, o nulo si no hay traducción. El frontend los pide con el marcador
  `# @translation ProductLanding: …` (`lib/landings/queries.ts`) y los lee con `pickTranslated`. Una
  consulta propia de la instancia que pida `*En` debe migrar a `translation`.
- **Sin migración de datos:** las traducciones de los campos escalares siguen en
  `_hwe_landing_<campo>_<idioma>` (el inglés de v1 es `_en`) y las de las listas en `i18n.<idioma>`
  dentro de la fila. Los idiomas son los secundarios del sitio (`i18n.locales`), N en vez de solo inglés:
  una traducción de un idioma que el sitio no declara no se guarda.
- **(contrato) Íconos por filtro.** El set neutro (12 claves) vive en `Fields::DEFAULT_ICONS`; una
  instancia lo amplía con `hwe_product_landing_icons` (clave en minúsculas → etiqueta) y declara los
  mismos dibujos en su frontend. `Fields::ICONS` desaparece (era una constante; usa `Fields::icons()`).
- **(contrato) Ruta y lectores.** La landing vive en `/products/[slug]/learn` (antes la ruta la ponía cada
  instancia). Lectores nuevos en `lib/landings/`: `getProductLanding(slug, locale)`,
  `getPublishedProductLandingSlugs()`, `getPublishedProductLandingLocales()`, `hasProductLanding()` y
  `getRelatedProductLandings()`. La landing se lee en su propia consulta (no dentro de la ficha), así que
  un WordPress sin el plugin no rompe la ficha.
- **Sin traducción no se anuncia el idioma:** una landing solo aparece en el hreflang y el sitemap de un
  idioma si tiene traducción de alguno de sus campos de peso (título SEO, subtítulo del hero, cuerpos
  educativo y «sobre el producto», texto de cierre). Sin ella la dirección existe y sirve el idioma por
  defecto con `lang` correcto.
- **(contrato) Revalidación.** El plugin pide el tag `products` por sí mismo (y lo declara en
  `hwe_revalidation_tags`); ya no depende solo del webhook `product.updated` de WooCommerce.
- **Arreglado:** `video_poster` no estaba en el formulario, así que cada guardado borraba la miniatura del
  video. El formulario ya la ofrece.
- **No se porta el atajo de publicación en lote** del Control Center de la instancia de origen: la
  publicación se hace con la casilla «Publicar landing» de cada ficha. El vídeo se enlaza a YouTube (la
  CSP del framework tiene `frame-src 'none'`): incrustarlo es una decisión de la instancia.

### Módulo `landings` (F5)

- **Nuevo plugin `hwe-landings`** (módulo `landings`): el motor de landings editoriales de las
  instancias derivadas, **sin** sus landings estáticas. Activa el módulo con `modules` en
  `instance.config.json`. El núcleo reserva el grupo raíz `landings` (vacío) en el Control Center, como
  `shipping`.
- **(breaking) `landing_pages` → `landings`.** El nodo raíz `landing_pages` (con `editorial`,
  `editorial_registry` y `product`) de una instancia derivada pasa a `landings.registry` (el texto
  `identificador | Nombre | tipo`) y `landings.editorial.<id>`. El identificador y su contenido se
  conservan: hay que mover la configuración guardada (o sembrarla de nuevo con `wp hwe setup`).
- **(breaking) Los campos `*_en` pasan a variantes por idioma.** `title_en`, `body_en`, `cta_label_en`…
  se sustituyen por `<campo>_<idioma>` para cada idioma de `i18n.locales` (`title_en`, `title_pt_br`…).
  La URL por idioma pasa de `url.path_en` a `url.path_<idioma>` (el de `en` se llama igual). Desaparece
  `image_en` (una imagen por idioma): las imágenes no se traducen.
- **(breaking) `url.base`: `learn` → `area`.** El valor `root` no cambia. El área sigue siendo
  `/learn/<tramo>`; antes el nombre público del área lo fijaba la instancia.
- **(contrato) Landings con diseño propio.** Las declara la instancia con `hwe_landings_static_entries`
  en el backend (`id => ['label', 'jsonld', 'base']`) y con `instanceRegistry.landings.staticEntries` en
  el frontend: `STATIC_EDITORIAL_ENTRIES` y los mapas de tu `registry.ts` pasan a ser DATOS del registro
  (`uniqueSections`, `consumesBase`, `faqAside`, `hints`). Un identificador del panel que choque con una
  estática se ignora.
- **(breaking) Frontend.** `getEditorialLanding` / `buildEditorialRegistry` leen `config.landings` (antes
  `config.landing_pages`); `EditorialUrlBase` es `"area" | "root"` (antes `"learn" | "root"`) y el href
  de la raíz es un `string` (`/<tramo>`), no un objeto tipado de `next-intl`. `pathEn` desaparece:
  `entry.paths[locale]` y `pathFor(entry, locale)` sirven N idiomas. `FAQ_ASIDE_SECTION`,
  `UNIQUE_SECTIONS` por slug y `LEARN_PRODUCT_GROUP_ORDER` pasan a `entry.faqAside`, al mapa
  `unique-sections.tsx` de tu instancia y a `instanceRegistry.landings.productGroupOrder`.
- **(contrato) Tramos reservados.** La lista sale de `reserved-segments.ts` (antes de `routing.pathnames`,
  que el framework no usa). Si tu instancia añade una ruta de UN solo tramo bajo `app/[locale]/`,
  decláralo en `instanceRegistry.landings.reservedRootSegments`: el test
  `landings-reserved-segments.test.ts` falla si no.
- **Landing asociada a un producto.** Se sirve en `/products/[slug]/learn` (antes en la ruta de la
  instancia): precedencia landing de producto > editorial asociada > 404. `getProductBoundLandingSlugs`
  es la unión de los dos mecanismos y alimenta el índice y el sitemap.
- **(contrato) Tipos de campo.** `landing_registry` y `registry_type` salen del núcleo del Control Center
  y los registra el módulo (`hwe_control_center_field_types`). El tipo de una fila guardada se edita en
  el bloque de su landing y escribe en la misma fila del registro.
- **No se porta:** las secciones y datos propios de las landings de la instancia de origen (documentos
  descargables, tarifas, canales del hero, vídeo de la FAQ, grupos de productos de línea, categoría
  asociada y su botón); si tu instancia los necesita, añádelos con `hwe_control_center_schema` dentro de
  `landings` o en `instance`.
- **Locaciones de banner:** el módulo añade `landing-<id>` a `hwe-banners` por cada landing registrada
  (estáticas y del panel).
- **Revalidación:** tag `landings` (el frontend lo acepta desde esta versión).

### Módulo `external-integration` (F5)

- **Nuevo plugin `hwe-external-integration`** (módulo `external-integration`): sustituye a los mu-plugins
  de acceso y de guarda de GraphQL de un integrador concreto en las instancias derivadas (`hwe-*-access.php` y
  `hwe-*-graphql-guard.php`: **bórralos** y activa el módulo). El rol es `hwe_integration` (el mismo).
- **(breaking) Constantes y entorno.** `<INTEGRADOR>_ALLOWED_IPS` pasa a `HWE_INTEGRATION_ALLOWED_IPS`
  (compose, `.env` y `.env.prod`); la IP la sigue decidiendo `REMOTE_ADDR`. Los códigos de error de
  la cuenta de servicio pasan a `hwe_integration_ip`, `hwe_integration_graphql_only` y
  `hwe_integration_no_login`.
- **(contrato) La puerta de red exige el módulo.** `hwe_bff_only_is_integration_call()` (en
  `hwe-bff-only.php`) solo devuelve `true` si el módulo la enciende (`hwe_integration_gate_enabled`): sin
  él, una IP de la lista no abre GraphQL. La Store API y `hwe/v1/auth|consent` siguen cerradas también
  para ella. `hwe_bff_only_is_internal_call()` desaparece (el BFF se identifica con el secreto).
- **(contrato) Application Passwords.** `security.php` las deja apagadas salvo que un módulo las
  encienda con `hwe_application_passwords_enabled`; el módulo las limita a su usuario de servicio.
- **(contrato) Política por filtro.** Lo que antes eran constantes del archivo de la instancia
  (operaciones raíz, campos vetados, claves de `metaData`, estados sin pagar) es ahora el filtro
  `hwe_integration_policy`. Por defecto: leer pedidos (`order`, `orders`), `updateOrder` solo con el
  estado y solo las claves de seguimiento de `hwe-order-tracking`. **Suelos** que ningún filtro rebaja:
  `login`, `registerUser`, `users`, `customers`… nunca se abren; los campos vetados del defecto no se
  quitan; un pedido sin pagar solo se cancela.
- **(breaking) La lista por defecto es más estrecha:** `product` y `products` ya no se pueden leer
  (los productos de las líneas llegan por `lineItems`). Si tu integrador los lee, ábrelos con
  `$policy['queries'][] = 'products'`.
- **Script:** `backend/scripts/verify-integration.sh [tracking|gate|access|guard|all]` sustituye al
  específico del integrador.

### Campos de producto declarativos (F5)

- **Nuevo mu-plugin `hwe-product-fields`** (siempre activo; sin campos propios): sustituye a los mu-plugins
  de una instancia derivada que añadían una caja y un campo de WPGraphQL por dato de producto (modo de uso,
  composición, textos de la línea…). **Bórralos** y declara los campos con el filtro `hwe_product_fields`.
- **(breaking) GraphQL.** En lugar de un campo por dato (`Product.dosage`, `dosageEn`…), una lista
  `Product.hweFields(locale)` de pares `{ key, value }` ya resueltos al idioma. Las consultas de la instancia
  que pedían `dosage`/`dosageEn` migran a `hweFields(locale: $locale) { key value }` y a
  `product.fields.dosage` (tipado por *augmentation* de `ProductFieldValues`). Un `*En` desaparece: el
  idioma lo resuelve el campo.
- **Sin migración de datos:** la meta `_hwe_<clave>` y `_hwe_<clave>_en` es la misma que ya guardaban esos
  mu-plugins. Si la instancia usaba otra clave de meta, el campo declarado debe llamarse igual que el sufijo
  tras `_hwe_`.
- **(contrato) Claves reservadas:** `name`, `short_description`, `description`, `seo_title`,
  `seo_description`, `slug` y el prefijo `landing_`.
- **(contrato) Frontend:** `ProductDetail.fields` (mapa clave → texto, vacío si no hay campos) y
  `InstanceRegistry.productFields` (clave → `{ type, label? }`). La consulta `ProductBySlug` gana la variable
  `$locale`.

### Detalles de línea de pedido (F5)

- **Nuevo mu-plugin `hwe-order-item-details`** (siempre activo; sin detalles propios): sustituye a los
  mu-plugins de una instancia derivada que cableaban a mano la Store API para guardar un dato por línea
  (filtros `woocommerce_store_api_add_to_cart_data`, `woocommerce_get_item_data`,
  `woocommerce_checkout_create_order_line_item`…). **Bórralos** y declara el dato con
  `hwe_order_item_details`.
- **(contrato) Alta:** el dato viaja en `extensions.<clave>` de `cart/add-item`; el BFF acota claves y
  tamaños y WordPress valida con el validador declarado. Un valor inválido o ausente (si es obligatorio) es
  un 400 y no entra al carrito.
- **(contrato) Meta del pedido:** `meta_key` (visible, llega a los correos) y `_hwe_item_<clave>` (dato
  máquina). Si la instancia ya guardaba su dato con otra clave visible, decláralo con `meta_key` para no
  romper pedidos anteriores ni sus plantillas de correo.
- **(contrato) Frontend:** `cartApi.addItem(id, quantity, extensions?)`, `useCart().addItem` con el mismo
  tercer argumento y `StoreCartItem.item_data`.
- **No se porta** lo específico de una instancia (catálogos de una marca concreta): era una declaración, no núcleo.

### Verificación de módulos (F5)

- **Nuevo script `backend/scripts/verify-modules.sh [static|toggle|i18n|country|integration|all] [--strict]`.**
  `static` (sin pila, también en CI) exige por módulo su entrada, `README.md` y `MANUAL.md`, que esté
  montado en los tres servicios de WordPress de `docker-compose.yml` y que los catálogos de PHP y TS
  coincidan. Contra la pila: `toggle` enciende y apaga cada módulo y comprueba `config.modules` y sus rutas
  REST; `i18n` una traducción a un segundo idioma; `country` el paquete del país; `integration` ejecuta
  `verify-integration.sh all` con el módulo encendido y lo deja como estaba.
- **(contrato) `docker-compose.yml` monta ahora los plugins de módulo del catálogo** en `wordpress`, `wpcli` y
  `wp-cron` (antes solo 4: `shipping`, `product-landing`, `landings`, `customer-identity` y
  `external-integration` no se podían activar en la pila). Una instancia que mantenga su propio compose debe
  montar cada plugin de módulo que use; `verify-modules.sh static` lo comprueba sobre el compose del repo.
- **(corregido) `external-integration`: la IP autorizada recibía 404 aunque el módulo estuviera activo.**
  El módulo registraba `hwe_integration_gate_enabled` en `plugins_loaded`, y WPGraphQL‑WooCommerce pregunta
  `is_graphql_http_request()` antes en esa misma fase y WPGraphQL cachea la respuesta. La puerta se enciende
  ahora al cargar el archivo del plugin (`Plugin::boot()`). Si copiaste el módulo a una instancia, actualízalo.
- **(CI) El job e2e hace una segunda pasada SIN módulos** (`tests/e2e/modules-off.spec.ts`): rutas del BFF
  en 404, páginas de landings inexistentes y fuera del sitemap.

### Infraestructura y CD (F4)

- **El `Dockerfile` del frontend exige `--build-arg WORDPRESS_PUBLIC_URL`** y falla pronto sin
  ella (antes construía con el valor por defecto y la imagen servía una CSP que autorizaba
  `http://localhost:8080`). El workflow de CD y `docker compose … build frontend` ya la pasan
  (CD: variable de repositorio `WORDPRESS_PUBLIC_URL`). Otros args que el build congela:
  `NEXT_PUBLIC_SITE_URL`, `CSP_ANALYTICS_PROVIDERS`, `SENTRY_DSN`.
- **`npm run build` ya no type-chequea las pruebas** (`tsconfig.build.json`): algunas importan
  archivos de fuera de `frontend/` y el contexto de Docker no los trae. `npm run type-check`
  (CI) sigue cubriéndolas. `frontend/public/` existe (la imagen lo copia) y `.dockerignore` deja
  de excluir `tests/` por el mismo motivo.
- **`postinstall` parchea Next** (`scripts/patch-next-isr-headers.mjs`): en un MISS, una redirección
  dentro de una página ISR salía con `Location` duplicado (reproducido en Next 16.4.0). El script
  comprueba la versión EXACTA y **falla la instalación** si `next` cambia: hay que volver a
  reproducir el problema y, si ya no ocurre, retirar el script y su test.
- **`docker-compose.prod.yml`:** servicio `wp-cron` (con `DISABLE_WP_CRON`; sin él los eventos
  programados solo corrían con visitas al panel), volumen `wordpress_core` compartido con
  `wpcli`/`wp-cron` y, en solo lectura, `caddy`; MariaDB con buffer pool configurable;
  `frontend.build` con los args; `GRAPHQL_TIMEOUT_MS`/`CONFIG_TIMEOUT_MS` de runtime
  (25 s / 15 s); volumen `next_image_cache`; `--save 900 1` en Redis. **Tras actualizar:**
  `docker compose … up -d` recrea los servicios cambiados y `docker compose … run --rm wpcli`
  no hace falta de nuevo. Define `WORDPRESS_PUBLIC_URL` en `.env.prod` si difiere de
  `https://<PUBLIC_DOMAIN>`.
- **Seguridad — `wp cache flush` ya no borra el Redis del frontend.** WordPress y el BFF comparten
  Redis (revocación de tokens, rate-limit, idempotencia, 2FA); «Flush cache» de Redis Object Cache
  hacía `FLUSHDB` y se llevaba todo, incluidas las listas de revocación (un token revocado volvía a
  valer). WordPress usa ahora `WP_REDIS_PREFIX='hwe-wp:'` y `WP_REDIS_SELECTIVE_FLUSH` (dev y prod).
  **Al actualizar, la caché de objetos de WordPress se rehace** (cambia el prefijo).
- **Caddyfile:** `/wp-content/*` lo sirve Caddy desde disco (los `.php` siguen yendo a Apache);
  el frontend reintenta la conexión 30 s durante el despliegue (antes 502); redirect opcional
  `/wp-admin` → `ADMIN_DOMAIN` y sitios opcionales en `caddy/conf.d/*.caddy`
  (`caddy/README.md`: el panel en `admin.<dominio>`).
- **Desarrollo:** `docker-compose.yml` monta los plugins propios (`hwe-banners`,
  `hwe-site-reviews`, `hwe-coupon-rules`, `hwe-consent-log`) y tiene `wp-cron`; antes `setup.sh`
  avisaba de que `hwe-banners` no existía.
- **CD:** exige la CI en verde para el commit, construye con los build-args, despliega con
  `up -d` (toda la pila), recarga Caddy, calienta la caché y comprueba rutas reales; `image_tag`
  en el disparo manual permite volver a una imagen ya publicada sin construir.
- **Nuevo:** `backend/scripts/warm-cache.sh`.

### Operación (F1)

- **Un backup que muere ya no deja el sitio sin copias.** `backup-cron.sh` guardaba su lock sin
  dueño: si el proceso moría (OOM, un manual interrumpido), el lock quedaba puesto y **todas** las
  corridas siguientes se omitían con «ya hay un backup en curso» —en la instancia donde se vio, 18
  días sin copia automática y sin ningún aviso—. Ahora el lock guarda el PID y se retira si el
  dueño no existe o si lleva más de 6 h (`HWE_BACKUP_LOCK_MAX_AGE_MIN`).
- **El contenedor `backup` monta la carpeta `backend/scripts`, no tres archivos sueltos.** Un bind
  mount de un archivo fija su inodo: `git reset --hard` lo sustituye y el contenedor seguía con la
  versión vieja (y sin la configuración del panel) hasta recrearse. Los scripts viven ahora en
  `/opt/hwe/scripts/` (antes `/usr/local/bin/`): actualiza cualquier comando propio. Tras
  actualizar, `docker compose -f docker-compose.prod.yml up -d backup` recrea el contenedor.
- **(contrato) La base de datos de producción es un volumen EXTERNO.** `db_data` era un volumen
  normal: `docker compose down -v` se llevaba la base de datos, y su nombre salía del nombre del
  proyecto, así que un `up -d` desde otro directorio (o con otro `-p`) creaba un volumen **nuevo
  y vacío** y arrancaba la tienda en blanco, sin error. Ahora es `external: true`, con el nombre
  `HWE_DB_VOLUME` (por defecto `hwe_db_data`): `down -v` no lo toca y, si no existe, `up` falla.
  **Antes de actualizar una instalación existente** pon en `.env.prod` `HWE_DB_VOLUME=<tu
  volumen actual>` (`docker volume ls | grep db_data`, suele ser `<directorio>_db_data`); sin
  eso, `up` falla con «external volume … not found» (no arranca vacío). En una instalación
  nueva: `docker volume create hwe_db_data` una vez. El compose de desarrollo no cambia.
- **`COMPOSE_FILE=docker-compose.prod.yml` en `.env.prod`.** Sin `-f`, `docker compose
  --env-file .env.prod …` usaba el compose de **desarrollo** sobre producción (db y wordpress
  recreados con otra configuración, puertos publicados). `.env.prod.example` ya la trae:
  añade la línea a tu `.env.prod` si lo creaste antes de la v2 (el archivo real no se
  versiona); un `-f` explícito, como el del CD, sigue mandando.
- **El CD de producción hace una copia de la base de datos antes de desplegar** y se detiene si no
  hay un volcado de los últimos 15 minutos.
- **Las copias automáticas de producción no funcionaban en la v1.0; ahora sí. Recrea el contenedor
  `backup`:** `docker compose -f docker-compose.prod.yml up -d --force-recreate backup`. Eran dos
  fallos encadenados, reproducidos con Docker: (1) el entrypoint hacía `chmod +x` sobre un script
  montado `:ro`, que falla siempre (EROFS) y, con `set -e`, dejaba el contenedor en **bucle de
  reinicios**; (2) con `cap_drop: ALL`, `crond` no puede lanzar ninguna tarea y la descarta en
  silencio. Ahora el job se lanza con `/bin/sh`, el servicio recupera solo `SETUID` y `SETGID`, y
  la salida de cada copia (resultado y fallos) va a `docker logs hwe_backup` en vez de a un archivo
  interno. Comprueba tras desplegar: `docker logs hwe_backup` y `ls backups/`.
- **Los scripts de copia y restauración ya no ponen la contraseña de MySQL en la línea de
  comandos** (`-p…` se veía en `ps aux` y `/proc/<pid>/cmdline`): va por `MYSQL_PWD`. Además
  vuelcan a un archivo intermedio y comprueban cada paso (en `/bin/sh` no hay `pipefail`, así que
  `mariadb-dump | gzip` daba por bueno un volcado que fallaba a medias), no dejan ninguna copia
  parcial si algo falla, y `restore.sh` verifica la integridad del volcado **antes** de pedir la
  confirmación destructiva. La retención ya no traga sus errores.
- **`backup.sh` y `restore.sh` leen el `.env` como datos, no con `source`**
  (`scripts/lib/load-env.sh`): un valor con espacios sin comillas ya no los rompe y una línea con
  `$(…)` ya no se ejecuta. Como en Docker Compose, una variable ya definida en el entorno gana
  sobre el `.env`.
- **Apache tiene techo de procesos en producción** (`backend/config/apache-mpm.conf`, montado en
  `conf-enabled/`): la imagen permitía 150 workers y los hijos no se reciclaban, así que bajo carga
  el contenedor moría por OOM. Va calibrado al límite de 768 MB de la plantilla (5 workers); si
  subes `deploy.resources.limits.memory` del servicio `wordpress`, sube también
  `MaxRequestWorkers` (el archivo explica la fórmula). Reinicia el contenedor `wordpress`.
- **Caddy manda cabeceras de seguridad en las rutas que sirve WordPress** (`/wp-admin`,
  `/wp-login.php`, `/wp-json`, `/wp-content`), que no pasan por Next: HSTS, `X-Content-Type-Options`
  y `Referrer-Policy` con el mismo valor que `next.config.mjs`, y `X-Frame-Options: SAMEORIGIN`
  (el frontend sigue con `DENY`).
- **`setup.sh` ya no instala un plugin cuya descarga no coincide con su SHA-256.** Antes, con un
  hash distinto, instalaba igualmente desde la URL directa (JWT Auth y WooGraphQL), y
  wp-graphql-cors no se verificaba. Ahora: JWT Auth (imprescindible) **aborta**; CORS y WooGraphQL
  desde GitHub (opcionales) se omiten con aviso. Los hashes se pueden sobrescribir por entorno
  (`JWT_AUTH_SHA256`, `WOOGRAPHQL_SHA256`, `WPGRAPHQL_CORS_SHA256`) para subir de versión; cambia
  siempre versión y hash a la vez.
- **`generate-woo-keys.sh` no imprime las claves completas si ya las escribió** en
  `.env`/`frontend/.env.local` (solo una confirmación truncada); con `--print-only`, o si la
  escritura falla, sí las muestra.
- **Se elimina `BackupConfig::triggerNow()`**: un `exec()` sin llamadores y sin comprobación de
  capacidad. Un test impide que el código PHP propio ejecute procesos del sistema.
- **`.gitignore` cubre `.env.prod`, `*.tar.gz` y `/backups/`.** Si tu instancia versionó alguno,
  retíralo del índice (`git rm --cached`) y rota los secretos que contuviera.
- **Nuevo `backend/scripts/verify-security.sh`**: comprueba con tráfico HTTP real que la pila está cerrada
  (GraphQL/Store API/`hwe/v1/auth` → 404 sin el secreto, webhooks, login con 2FA sin tokens, cabeceras).
  Ejecútalo tras desplegar la v2 (ver `docs/SECURITY.md`); con `--strict` no omite nada en silencio.

### Tooling

- **CI:** nuevo paso `npm run audit:gate` (falla ante avisos `high`/`critical`, con una allowlist
  justificada en `frontend/scripts/audit-gate.mjs`), `npm run i18n:check` y el job `phpunit`.
  Las pruebas de PHP se ejecutan con `composer test` desde `backend/` (PHP 8.4).
- **ESLint:** se activa el preset `recommended` de `eslint-plugin-jsx-a11y`; el código de
  instancia con problemas de accesibilidad pasará a dar error de lint.
