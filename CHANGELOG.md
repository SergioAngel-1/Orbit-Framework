# Changelog

Todas las novedades relevantes de esta plantilla se documentan aquí.
El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el
versionado sigue [SemVer](https://semver.org/lang/es/).

## [Sin publicar]

## [2.21.0] — 2026-12-28

Un módulo nuevo, `abandoned-carts`, mide con datos propios cuántos carritos no acaban en compra y en
qué paso se pierden. Apagado por defecto: sin encenderlo nada cambia. Contrato **2.11.0**. Nota de
actualización en UPGRADE §3.28.

### Añadido

- **Módulo `abandoned-carts`, registro de carritos** (plugin `hwe-abandoned-carts`, apagado por
  defecto). Guarda una fila por intento de compra —abierto, con checkout, con pedido, comprado— a
  partir de los hooks de WooCommerce, sin correo, nombre, IP ni user-agent. Ajustes en Control
  Center → Carritos abandonados: horas para darlo por abandonado (24) y meses de conservación (24).
- **Panel WooCommerce → Carritos abandonados**: tasa con su base y su comparación, embudo hasta el
  pago, evolución semanal, productos más abandonados, tasa por dispositivo, cliente, cupón y origen,
  y tiempo hasta crear el pedido.
- **Señales del carrito desde el BFF** (módulo `abandoned-carts`). Las mutaciones envían a WordPress
  `X-HWE-Cart-Device` (`mobile`/`desktop`; el user-agent no se reenvía), el checkout avisa al abrirse
  con `POST /api/store/checkout/started` y el carrito de invitado que se sustituye al iniciar sesión
  se marca como descartado. Con el módulo apagado no sale nada, y un fallo al medir no afecta a la
  compra.
- **Origen del carrito, a cargo de la instancia (contrato 2.11.0).** `InstanceServerRegistry.cartSource`
  devuelve `{ type, source, medium, campaign }` a partir de las cabeceras de la petición; el núcleo lo
  envía en `X-HWE-Cart-Source`. `HWE_CORE_CONTRACT_VERSION` pasa a **2.11.0**. UPGRADE §3.28.
- **Carritos por tienda (tiendas por host).** Cada carrito guarda su ámbito y el panel permite ver una
  tienda o todas. Una tienda sin medición (`measurement: false` o `closed`) no se registra, y comprar en
  una tienda no excluye como duplicado un pedido sin pagar de otra.
- **Filtros del módulo para la instancia:** `hwe_abandoned_carts_track` (dejar carritos fuera),
  `hwe_abandoned_carts_awaiting_statuses` (estados de pedido propios que se cobran a mano) y
  `hwe_abandoned_carts_source_types` (nombres de los tipos de origen). `docs/PLUGIN_DEVELOPMENT.md`.

## [2.20.3] — 2026-12-27

El Control Center apilaba los avisos de wp-admin y el estado de la web sobre los ajustes (había
que bajar más de medio millar de píxeles para llegar a ellos) y dejaba sin usar el lado derecho.
Pasan a una columna lateral junto a la barra de guardado. Contrato sin cambios (**2.10.0**).

### Cambiado

- **Columna lateral en *HWE Config*.** Con 1040px o más de panel, la barra de guardado, la
  tarjeta «La web está al día» y los avisos de wp-admin van a la derecha, en ese orden, y la
  navegación y los ajustes empiezan bajo la cabecera. La barra sigue fija al desplazarse. El
  panel crece de 1264 a 1456px; la columna de lectura sigue en 760px como máximo y la lateral
  ocupa de 248 a 440px. Por debajo de 1040px, estado y avisos van encima, en las columnas que
  quepan; la barra queda fija arriba (al pie en móvil).
- Los avisos se recogen en servidor (`PanelNotices`), solo en esa pantalla: salen ya en la
  columna, sin salto al cargar y sin depender de JavaScript. El resto de wp-admin no cambia.
- El resultado de guardar, probar el correo o las copias sale encima de los ajustes, no con los
  demás avisos, y un error se anuncia al lector de pantalla (`role="alert"`).

### Seguridad

- **Dependencias con aviso, a la versión que lo cierra** (en `overrides`): `axios` 1.20.0 → 1.21.0
  (GHSA-6746-99mh-37fc) y `parse5` 8.0.1 → 8.1.1 (GHSA-wp8c-jm64-5g84), las dos altas.
  `npm run audit:gate` fallaba. Publicadas hace más de un mes.

## [2.20.2] — 2026-12-21

Los proveedores dinámicos del sitemap (contrato 2.10.0) rompían `next build` en cuanto leían
WordPress: el registro de la instancia va al bundle del cliente y Turbopack sigue los `import()`
perezosos. Pasan a un registro solo de servidor, `src/instance/registry.server.ts`, con su
frontera en ESLint, una guarda que recorre el grafo del registro y un build real en el job
«contrato». Contrato **2.10.0** con esta forma (la v2.20.x no se publicó). Nota de actualización
en `docs/UPGRADE.md` §3.27.

### Corregido

- **Los proveedores dinámicos del sitemap rompían `next build`.** `InstanceRegistry` está en el
  bundle del cliente (lo leen el routing, el `Link` traducido y los mensajes del cliente) y
  Turbopack sigue también los `import()` perezosos: un `sitemap.dynamic[].load` que leyera
  WordPress arrastraba `server-only` al cliente y el build fallaba («You're importing a module
  that depends on "server-only"»). Ni Vitest ni el type-check lo veían. Los proveedores se
  declaran ahora en el registro de SERVIDOR de la instancia, `src/instance/registry.server.ts`
  (`instanceServerRegistry: InstanceServerRegistry`, con `import "server-only"`), que solo
  importa `lib/instance/sitemap-dynamic.ts`; `dynamic` sale de `InstanceSitemap`. El framework y
  `examples/instance-minimal/` traen el fichero. Como la v2.20.x no se publicó, no hay periodo
  de transición; el contrato sigue siendo **2.10.0** con esta forma. UPGRADE §3.27.
- **Frontera del registro de servidor.** `tools/boundaries.json` declara los módulos de la
  instancia solo de servidor (`serverOnlyModules`) y quién puede importarlos; ESLint (regla
  «Registro de servidor») prohíbe importar `@/instance/registry.server` —también por ruta
  relativa o con `import()`— desde cualquier otro fichero, que podría acabar en el bundle del
  cliente. Los tests pueden.
- **Guarda del grafo del cliente.** `tests/unit/instance-registry-client-graph.test.ts` recorre
  los imports (estáticos, re-exports e `import()`) desde `src/instance/registry.ts` y falla, con
  la cadena entera, si alcanza un módulo `server-only`: lo que antes solo descubría `next build`.
  Corre en el framework, en el job «contrato» con el ejemplo vivo y en cada instancia.
- **Avisos para la instancia.** `tools/create-instance.sh` y `tools/upgrade-check.mjs` avisan si
  falta `frontend/src/instance/registry.server.ts` (el segundo, también si la release lo trae
  vacío) o si `registry.ts` sigue declarando proveedores dinámicos; `tools/doctor.mjs` lo
  comprueba en disco como check 9 («registro de servidor de la instancia»).
- **El contrato se prueba en Turbopack, no solo en Vitest.** El proveedor de
  `examples/instance-minimal/` lee la config del sitio (`getSiteConfig`, `server-only`) como lo
  haría uno real, y el job «contrato» ya construye el frontend con el ejemplo superpuesto: si el
  proveedor volviera al bundle del cliente, `next build` fallaría en CI.

## [2.20.1] — 2026-12-21

Correcciones de la revisión de la v2.20.0: la firma interna no se puede reescribir de método ni
repetir en una escritura, nunca va sin hora con la identidad de un cliente, y los scripts del
núcleo ya firman; las copias cifradas no pasan en claro por `./backups`, el remoto de rclone no
admite credenciales en línea, y `HWE_INTERNAL_LEGACY_SECRET` y `TRUSTED_PROXY_COUNT` llegan a
los dos lados con la pila de serie. Contrato sin cambios (**2.10.0**). Nota de actualización en
`docs/UPGRADE.md` §3.26.

### Seguridad

- **El interruptor de la transición de la firma interna llega a los dos lados.** Con la pila de
  serie, `HWE_INTERNAL_LEGACY_SECRET=false` no apagaba nada: el frontend no recibía la variable y
  WordPress no definía la constante. Ahora `docker-compose.yml` y `docker-compose.prod.yml` la
  pasan al servicio `frontend` y la definen en los bloques de `wp-config` desde
  `${HWE_INTERNAL_LEGACY_SECRET:-true}`, y WordPress lee el texto igual que el BFF (solo
  `false`/`0`/`off`/`no` la apagan). Comentada en `.env.example` y `.env.prod.example`.
- **Los scripts de shell del núcleo firman.** `warm-cache.sh`, `verify-security.sh`,
  `verify-modules.sh` y `verify-integration.sh` ya no envían el secreto en claro: firman con
  `backend/scripts/lib/internal-sign.sh` (`openssl dgst -sha256 -hmac`, el mismo canónico que
  Node y PHP; los dos vectores fijos se comprueban en `InternalSignShellTest`). La pila de pega
  de `verify-security.sh` comprueba la firma con el `hwe-bff-secret.php` real.
- **Copias cifradas sin paso en claro por `./backups`.** Con `BACKUP_AGE_RECIPIENTS`, el
  volcado, los uploads y la configuración se generan en un directorio de trabajo `0700` fuera
  de `$DEST` (`BACKUP_WORK_DIR`; vacío, el `/tmp` del contenedor: el `/dev/shm` de Docker mide
  64 MB y un tmpfs cuenta contra el límite de memoria del contenedor) y a `./backups` solo
  llega el `.age`. Al empezar, cada corrida retira los restos de una anterior interrumpida.
  Las copias en claro anteriores al cifrado siguen hasta que la retención las alcance;
  `docs/RUNBOOK.md` §1 explica cómo borrarlas a mano.
- **Una firma no se reescribe a otro método.** La firma cubre el método del transporte, pero
  WordPress aplica `?_method=` y `X-HTTP-Method-Override` a la petición REST: un GET firmado
  (incluso sin hora) podía ejecutarse como DELETE. `hwe_has_internal_secret()` rechaza ya
  cualquier petición cuyo método REST difiera del del transporte.
- **Sin firma «sin hora» con la identidad de un cliente.** Una lectura cacheable que llevara
  `X-HWE-Access-User` o el JWT del cliente (`Authorization: Bearer`) salía sin hora y,
  capturada, valía para siempre. `signInternalRequest()` la firma ya siempre con hora (lo
  heredan `wpFetch` y `fetchGraphQL`) y WordPress rechaza la combinación; las claves de Woo
  (`Basic`) no cuentan como identidad y las lecturas del catálogo siguen cacheándose.
- **Anti-repetición de escrituras firmadas.** Dentro de su ventana de ±5 minutos, una escritura
  firmada con hora capturada se podía repetir tal cual. WordPress registra ahora la firma de
  cada escritura con hora (todo lo que no sea GET/HEAD ni una consulta GraphQL de solo lectura)
  hasta que caduca —`wp_cache_add` atómico con Redis; transient sin caché de objetos— y rechaza
  la repetida. Para que un reintento legítimo no choque, toda firma con hora lleva un nonce
  aleatorio (`X-HWE-Nonce`), que entra en el canónico solo si viaja: los vectores sin nonce no
  cambian y hay uno nuevo con nonce, compartido por PHP, TypeScript y shell. UPGRADE §3.26.
- **`BACKUP_RCLONE_REMOTE` es el nombre de un remoto de `rclone.conf`.** Un remoto en línea
  (`:s3,secret_access_key=…:`) o con parámetros (`nombre,clave=…:`) llevaría credenciales al
  entorno, a `ps` y al log: la corrida lo rechaza (sin subir nada, con la copia local) y el
  log y el panel muestran solo el nombre. Documentado en RUNBOOK §1 y `.env.prod.example`.
- **`TRUSTED_PROXY_COUNT` llega también al frontend en producción.** `docker-compose.prod.yml`
  solo la usaba para la constante de WordPress: con un CDN en modo proxy delante de Caddy, el
  rate-limit del BFF seguía contando un salto y veía la IP del borde. DEPLOYMENT («IP real
  detrás de un CDN») y GO-LIVE explican que con un CDN va a `2` junto con sus rangos en
  `trusted_proxies` de Caddy, y que el núcleo solo lee `X-Forwarded-For`.

### Pruebas

- **Pasada de mutantes de la firma interna (v2.20.0, la que pedía el plan).** Se mutó a mano la
  implementación y se ejecutaron `InternalSignatureTest` (PHPUnit) y los tests de Vitest de la
  firma; murieron todos. En PHP: sin ventana de tiempo, sin cuerpo en el canónico, sin cabeceras
  de confianza, sin la hora en el canónico, sin la restricción de lectura de la firma «sin hora»
  en la puerta, sin `require_fresh`, la comparación de la firma ignorada y la cabecera antigua
  sin interruptor. En TypeScript: sin ventana, sin cuerpo, sin cabeceras de confianza, el proxy
  aceptando la firma sin hora, el handler aceptándola, la cabecera antigua sin interruptor, todo
  con hora, todo sin hora, el llamador imponiendo sus cabeceras de firma, una mutación GraphQL
  sin hora y `/api/revalidate` aceptando la firma sin hora (este último sobrevivió en la primera
  pasada y murió con un test añadido antes de publicar la v2.20.0). En la v2.20.1, cada
  corrección se comprobó en rojo contra el código anterior antes de pasar a verde.

## [2.20.0] — 2026-12-21

Las llamadas internas BFF ↔ WordPress van firmadas con HMAC y el secreto ya no viaja (la cabecera
antigua se acepta hasta la v2.21.0), las copias de seguridad se cifran y salen del servidor, la
instancia puede publicar fichas del CMS en el sitemap sin redesplegar y el CI se dispara también
en `master`. El contrato pasa a **2.10.0** (`sitemap.dynamic`). Nota de actualización en
`docs/UPGRADE.md` §3.25.

### Cambiado

- **El CI se dispara en `main` y en `master`**, y el modo instancia ya no depende solo de la
  variable de repositorio. Un primer job, `mode`, decide: `HWE_INSTANCE` manda si vale `true` o
  `false`; sin ella, el repo es una instancia si tiene `tools/boundaries.local.json` (la misma
  regla que los tests, `tests/helpers/instance-mode.ts`). `anti-instance`, `contract` y
  `mono-language` leen su salida, y `frontend` y `e2e` reciben `HWE_INSTANCE=true|false`. Antes,
  una instancia con rama `master` no tenía CI y una sin la variable corría la puerta
  anti-instancia contra su propio código. `tests/unit/ci-instance-mode.test.ts` ejecuta el script
  del job con cada combinación.

### Añadido

- **Copias de seguridad cifradas y fuera del servidor.** El contenedor `backup` cifra cada
  artefacto con `age` si hay claves públicas en `BACKUP_AGE_RECIPIENTS` (sale `<nombre>.age` y
  no queda ninguno en claro; un cifrado fallido hace fallar la corrida sin dejar nada de ella) y
  lo sube con `rclone` a `BACKUP_RCLONE_REMOTE`, con retención propia en el remoto
  (`BACKUP_REMOTE_RETAIN_DAYS`, solo artefactos de copia). Una subida fallida hace fallar la
  corrida, conserva la copia local y no borra ninguna anterior. La salida a Internet es
  opt-in: la capa nueva `docker-compose.backup-offsite.yml` da al contenedor una red propia y
  monta `./rclone` en solo lectura; la base sigue solo en `data`. La imagen trae `age` y
  `rclone`. Sin cifrado o sin remoto, el arranque y cada corrida lo avisan (log, resumen del
  panel y `encrypted`/`offsite`/`warnings` en `hwe-backup-status.json`); con ellos
  configurados y sin el binario, el contenedor no arranca. `restore.sh` descifra con
  `--identity` (o `BACKUP_AGE_IDENTITY`) a un temporal antes de comprobar nada, y el panel
  lista y descarga los `.age`. Puesta en marcha y prueba de restauración en `docs/RUNBOOK.md`
  §1–2; tests con dobles de `age` y `rclone` en `BackupEncryptionOffsiteTest`.

- **Entradas dinámicas del sitemap para la instancia (contrato 2.10.0).** (Forma corregida en la
  v2.20.2: los proveedores van en `src/instance/registry.server.ts`, no en `InstanceRegistry`.)
  `InstanceRegistry.sitemap` acepta `dynamic`: proveedores (`id`, `segment` —por defecto `catalogo`—, `tags`, `revalidate`
  y `load`) que el núcleo llama al servir su segmento, guardando el resultado en la caché de
  datos de Next con esas etiquetas (el webhook que refresca las fichas refresca el sitemap).
  Cada entrada es una página propia con, además, `locales`, `paths` por idioma y
  `lastModified`; como `pages`, gana a `exclude` y no se duplica. Un proveedor que lanza, no
  devuelve una lista o tarda más de 10 s se omite con el evento
  `instance.sitemap.provider_failed` y el resto del sitemap sale igual; una entrada mal formada
  se descarta con su evento. Una instancia sin el campo no cambia. Antes, las fichas del CMS
  solo entraban en el sitemap con un script que reescribía un JSON antes del build. `load` debe
  importar su lector de forma perezosa (el proxy también importa el registro); ejemplo en
  `examples/instance-minimal/`. `HWE_CORE_CONTRACT_VERSION` pasa a **2.10.0**.

### Seguridad

- **Firma de las llamadas internas BFF ↔ WordPress; el secreto ya no viaja.** Hasta ahora el BFF
  enviaba `HWE_REVALIDATION_SECRET` en claro en `X-HWE-Internal-Secret`, y la revalidación de
  WordPress firmaba solo el cuerpo (repetible para siempre): quien viera una cabecera una vez
  (un log, un proxy, un volcado) entraba en GraphQL, la Store API, `hwe/v1/*` y las APIs que
  entregan credenciales de pago. Ahora cada llamada lleva `X-HWE-Timestamp`,
  `X-HWE-Content-SHA256` y `X-HWE-Internal-Signature: v1=<HMAC-SHA256>` con ese secreto como
  clave, sobre un texto canónico (`HWE-HMAC-SHA256-V1`, método, ruta con consulta, hora, SHA-256
  del cuerpo y las cabeceras de confianza `X-HWE-Access-User`, `X-HWE-Scope` y
  `X-HWE-Scope-Isolation`). Ventana de **±300 s** (los relojes del BFF y de WordPress, en hora con
  NTP); comparaciones en tiempo constante. Cubre las dos direcciones: BFF → WordPress (`wpFetch`,
  GraphQL, wc/v3, Store API, refresco del JWT en el proxy, sonda de salud) y WordPress → BFF
  (`/api/revalidate`, `/api/consent-stats`). **Firma «sin hora»:** las lecturas que Next guarda
  en su caché de datos (GET/HEAD de `wpFetch` con `next.revalidate > 0`, etiquetas o
  `force-cache`, y consultas GraphQL cacheadas sin mutaciones) se firman sin marca de tiempo,
  porque las cabeceras son parte de la clave de esa caché y una marca por petición la anularía;
  WordPress solo la acepta para lecturas y las APIs internas de pagos e integraciones exigen la
  firma con hora (`hwe_has_internal_secret( $request, true )`). Transparente para quien use
  `wpFetch`, los clientes del núcleo y `hwe_has_internal_secret()`; `wpFetch` rechaza ahora un
  cuerpo que no se puede firmar (`FormData`, `Blob`, stream). **Transición:** WordPress y el BFF
  siguen aceptando la cabecera antigua (y la revalidación con `X-HWE-Signature`), con aviso en el
  log, hasta la **v2.21.0 (como tarde, 2027-03-31)**; se apaga antes con
  `HWE_INTERNAL_LEGACY_SECRET=false` (frontend) y `define( 'HWE_INTERNAL_LEGACY_SECRET', false )`
  (WordPress). Diseño en `mu-plugins/hwe-bff-secret.php` y `lib/security/internal-secret.ts`;
  tests con un vector fijo compartido por PHPUnit (`InternalSignatureTest`) y Vitest.
- **Dependencias con aviso, a la versión mínima que lo cierra** (solo el lockfile y el override
  ya existente de `@sentry/bundler-plugins`): `vite` 8.3.5 → 8.3.7 (GHSA-p4f5-76q4-ffq7,
  crítica, servidor de desarrollo; `npm run audit:gate` fallaba), `semver` 7.8.5 → 7.8.6 y
  6.3.1 → 6.3.2 (GHSA-rfgr-cjwv-66j6, ReDoS; llega a producción por `sharp`), `minimatch` del
  override de Sentry 11.0.8 → 11.0.10 (GHSA-3924-r96c-gp9w) y `typescript-eslint` 8.61.1 →
  8.73.0 (su `minimatch` 10, GHSA-g3hv-75wg-m249 y GHSA-c859-jr93-m5j4; solo lint). Todas
  publicadas hace más de 7 días y con procedencia SLSA de su repositorio oficial. `npm audit`:
  0 avisos.

## [2.19.1] — 2026-12-20

El CD y el job `config` de CI respetan las capas de Compose y la basic auth de una instancia, y
las acciones de terceros van fijadas por SHA. El contrato no cambia (**2.9.0**).

### Corregido

- **El CD carga las capas de Compose de la instancia.** `cd.yml` llamaba
  `docker compose -f docker-compose.prod.yml`, y el `-f` anula `COMPOSE_FILE` de `.env.prod`:
  una instancia con `COMPOSE_FILE=docker-compose.prod.yml:docker-compose.<capa>.yml` desplegaba
  sin su capa (variables de Caddy, montajes de `wpcli`…) y `--remove-orphans` podía quitar sus
  servicios. Ahora no se pasa `-f`: el despliegue lee `COMPOSE_FILE` del entorno o de
  `.env.prod` (como `docker compose`, con `backend/scripts/lib/load-env.sh`), la exporta y, sin
  ella, usa `docker-compose.prod.yml` como antes. Vive en `.github/scripts/deploy-remote.sh`,
  que el CD extrae del commit desplegado con `git show`.
- **El servidor despliega el commit del tag.** El CD no actualizaba el checkout antes del
  `up -d` (el comentario de `docker-compose.prod.yml` lo daba por hecho): Compose, Caddyfile y
  scripts eran los que hubiera en el servidor. Ahora hace `git fetch --tags` y
  `git checkout --detach <sha>`, y **falla si el checkout tiene cambios locales** en ficheros
  versionados.
- **Una configuración rota no llega a recrear la pila.** Antes del `pull`/`up -d`, el despliegue
  comprueba `docker compose config` y `caddy validate` con los montajes y variables del
  contenedor (`caddy/conf.d`, `site.d`, `admin.d`); si falla, vuelve el checkout atrás y no toca
  nada. En particular, `caddy/conf.d/admin.caddy` con `ADMIN_DOMAIN` vacía (Caddy no arrancaba
  y caía todo el sitio) se detecta con un mensaje propio. El ejemplo sigue sin valor por
  defecto, a propósito: Compose pasa la variable siempre (vacía si no está) y Caddy solo aplica
  `{$VAR:defecto}` a una variable sin definir; lo explican `caddy/admin.caddy.example` y
  `caddy/README.md`, que añade el `caddy validate` antes de `up -d`.
- **El smoke check funciona tras una basic auth.** Solo `/api/health?ready=1` es obligatorio;
  `/`, `/robots.txt` y `/sitemap.xml` usan el secreto opcional `SMOKE_BASIC_AUTH`
  (`usuario:clave`) y, sin él, un 401 se salta con un aviso (con él, es un fallo).
  `.github/scripts/smoke-check.sh`.
- **El job `config` de CI valida lo que arranca el servidor:** la combinación de Compose de la
  instancia (variable de repositorio `COMPOSE_FILE_PROD` o `COMPOSE_FILE` de `.env.prod.example`)
  y el Caddy de Compose con `caddy/conf.d`, `site.d` y `admin.d` montados.
- **Acciones de terceros fijadas por SHA** (`appleboy/ssh-action`, `docker/*`,
  `gitleaks/gitleaks-action`, `shivammathur/setup-php`), con la versión en un comentario y sin
  cambiar de versión. `packages: write` pasa del workflow de CD al job que publica la imagen.

Nota de actualización en `docs/UPGRADE.md` §3.24.

## [2.19.0] — 2026-12-20

La cabecera del Control Center dice si la web tomó el último guardado, en lugar del botón
«Ver API». El contrato no cambia (**2.9.0**).

### Cambiado

- **La cabecera del Control Center dice si la web tomó el último guardado.** Sustituye al
  botón «Ver API», que abría el JSON de `/wp-json/hwe/v1/config`: enseñaba lo que tiene
  WordPress y no lo que sirve la web, y por la caché de 5 minutos de esa respuesta podía enseñar
  la config de antes justo después de guardar. Ahora el guardado del panel, `wp hwe setup` y la
  importación de config esperan la respuesta de `/api/revalidate` (`Revalidation::confirm`,
  5 s como máximo) y `WebSync` la guarda: «La web está al día» o qué falló y qué revisar (secreto
  distinto, frontend inalcanzable, HTTP de error). Si falla, el guardado avisa además junto a
  «Configuración guardada» y `wp hwe setup` lo da como *warning*. «Comprobar ahora» repite la
  revalidación sin guardar. El JSON sigue a mano como «Config pública (JSON)», sin la caché del
  navegador. Las demás revalidaciones (productos, menús, entradas…) siguen sin esperar.

### Eliminado

- La cabecera `X-HWE-Config-Version` de `/wp-json/hwe/v1/config`: era la hora de la respuesta,
  no una versión, y nada la leía.

## [2.18.1] — 2026-12-20

### Corregido

- **La suite del núcleo pasa en una instancia con módulos retirados del disco.** Con
  `tools/modules.mjs apply`, los tests que cargan o leen el código de un módulo ausente (no existe
  `plugins/hwe-<id>/hwe-<id>.php`) fallaban: `composer test` (loyalty, memberships, banners,
  landings…), `product-landing-parity` y una prueba de `modules-tool`. Ahora se **saltan** con el
  motivo («módulo «<id>» fuera del disco»), nunca cuentan como pasados. Un mecanismo por lado: en
  PHPUnit, el `TestCase` base (`backend/tests/Modules.php`): `loadOwnFile()` salta solo con
  cualquier ruta de un módulo ausente, `requireModules()` lo pide de forma explícita y el atributo
  `#[RequiresModules(...)]` lo declara en los tests del Control Center que usan los plugins en disco
  como datos (sin argumentos, los once); en Vitest, `describeWithModule()`
  (`frontend/tests/helpers/modules.ts`). Con todos los módulos en disco se ejecuta lo mismo que
  antes. Las clases de prueba que heredaban de clases de `hwe-memberships` se cargan ahora en
  `setUp()` desde ficheros aparte. Nota en `docs/UPGRADE.md` §3.23.

## [2.18.0] — 2026-12-20

El grupo «Módulos» del Control Center se genera desde el catálogo de módulos y cada entrada
activa o desactiva su plugin; cada instancia elige además qué plugins de módulo lleva. El contrato
no cambia (**2.9.0**): `config.modules` conserva su forma.
Notas de actualización en `docs/UPGRADE.md` §3.22 y §3.23.

### Añadido

- **Una entrada por módulo instalado en *HWE Config → Módulos*.** La lista ya no está escrita a
  mano en `PanelMap` (Fidelización, Membresías, Landings, Banners): la genera `ModulePanel` desde
  `Modules::catalog()`, con una entrada por cada módulo cuyo plugin esté instalado, también los
  que añade una instancia con `hwe_modules_catalog`. Un módulo sin plugin no aparece.
- **Interruptor por módulo = activación del plugin.** Al guardar, activa o desactiva el plugin
  (permiso `activate_plugins` además del del panel, mismo nonce). Si WordPress se niega (p. ej.
  `Requires Plugins: woocommerce` sin cumplir) se avisa y el módulo queda como estaba; activar y
  desactivar revalidan como desde *Plugins* (`site-config`, `products`, `memberships`).
- **Accesos de cada módulo** a sus pantallas de wp-admin (Banners, tarifas y métodos de envío,
  reseñas del sitio, cupones, consentimientos, fidelización, membresías). Sustituyen al caso
  especial «Gestión de banners», que mostraba lo mismo solo para Banners.
- **Filtro `hwe_modules_panel`**: una instancia declara para sus módulos la etiqueta, el dashicon,
  la intro, los accesos y `locked` (no desactivable desde el panel). Basta para una entrada que
  sea solo un acceso a un tipo de contenido propio, bloqueada y sin campos
  (`docs/PLUGIN_DEVELOPMENT.md` §0).

- **Cada instancia elige qué plugins de módulo lleva, con la clave `modules`.** `wp hwe setup`
  guarda la elección (`Modules::selection()`, opción `hwe_modules_selected`) y, desde entonces, un
  módulo del catálogo que no esté en ella no sale en *Plugins* ni en `wp plugin list`, no tiene
  entrada en *HWE Config → Módulos* y su activación se rechaza. Si otro plugin activo lo exige
  (`Requires Plugins`), el setup no lo apaga: lo conserva y avisa. Sin la clave, nada cambia.
- **`tools/modules.mjs`** (`status` / `apply [--dry-run]`): deja en el disco del clon solo los
  módulos elegidos (los demás, con su `README.md`) mediante sparse-checkout, así que una
  actualización del framework sigue actualizando los elegidos y no devuelve los demás ni da
  conflictos. Se niega si borraría cambios locales o dejaría a un plugin sin su dependencia.
  `tools/create-instance.sh --modules a,b,c` lo aplica en el alta. Tests:
  `tools/tests/modules.test.sh` (con git real, merge de una release incluido) y
  `frontend/tests/unit/modules-tool.test.ts`.

### Cambiado

- **El guardado de *HWE Config* redirige a la página (POST → redirect → GET)**: activar un plugin
  a mitad de petición dejaba el menú y el esquema de esa petición como estaban. Los avisos se
  muestran tras la redirección y la pestaña abierta (`#pestaña`) se conserva.
- Los ajustes de una pestaña de módulo van bajo la sección «Ajustes», tras «Estado del módulo».
  La pestaña del módulo `shipping` es `#module-shipping` (`#shipping` sigue siendo «Envíos»).

## [2.17.0] — 2026-12-15

Una instancia con Client Components propios declara sus namespaces de mensajes. El contrato no
cambia (**2.9.0**): el campo es solo de frontend y lo impone su tipo. Nota de actualización en
`docs/UPGRADE.md` §3.21.

### Añadido

- **`InstanceRegistry.clientNamespaces`** (opcional, solo datos): namespaces de mensajes que leen
  los Client Components de la instancia. `pickClientMessages` manda al navegador los de
  `CLIENT_NAMESPACES` más estos, sin duplicados (`clientNamespaces()` da la lista), y
  `lib/i18n/client-messages.test.ts` acepta la unión al recorrer los Client Components. Antes, una
  instancia con un Client Component propio no tenía cómo declararlos: el test fallaba en su CI y,
  bajo el layout del núcleo, sus textos salían como clave cruda en el navegador. Un namespace
  declarado que no exista en el catálogo de algún idioma hace fallar el test. Sin el campo, el
  resultado es idéntico. El ejemplo vivo declara uno con su Client Component. Nota en
  `docs/UPGRADE.md` §3.21.

## [2.16.2] — 2026-12-14

Las páginas estáticas salían sin datos hasta 5 minutos después de cada despliegue. El contrato no
cambia (**2.9.0**). Nota de actualización en `docs/UPGRADE.md` §3.20.

### Corregido

- **Portada y catálogo vacíos tras desplegar.** La imagen se construye sin WordPress: las páginas
  estáticas/ISR se prerenderizan con datos vacíos y Next las da por frescas durante su ventana de
  revalidación (300 s), así que los `GET` de `warm-cache.sh` recibían `x-nextjs-cache: HIT` con la
  página vacía. Ahora el script, si tiene `HWE_REVALIDATION_SECRET` (del entorno o de
  `WARM_ENV_FILE`), manda antes un `POST /api/revalidate` firmado con `{"tag":"*"}` y pide cada ruta
  clave **dos veces** (la primera dispara la regeneración, la segunda comprueba). Sin secreto avisa y
  calienta como antes. El secreto no se imprime ni llega a `curl` (solo la firma).
- **Sitemap vacío (sitio en `noindex`).** `warm-cache.sh` lo avisa y calienta solo `WARM_ROUTES`, en
  vez de decir que no pudo leerlo.

### Añadido

- `POST /api/revalidate` acepta, solo con firma HWE válida, `{"tag":"*"}`: revalida todas las
  etiquetas conocidas (`CORE_HWE_TAGS`, que incluye `products`, más
  `instanceRegistry.revalidationTags`) y responde `{ revalidated, tag: "*", tags, now }`. Cualquier
  otro valor desconocido sigue siendo 400; sin firma o con firma mala, 401; el webhook de WooCommerce
  sigue revalidando solo `products`.
- CD: el paso de calentado pasa `WARM_ENV_FILE=.env.prod`, así que el secreto sale del servidor y no
  es un secreto de GitHub. La pasada en segundo plano lleva `WARM_REVALIDATE=0`.

## [2.16.1] — 2026-12-14

### Corregido

- `docker-compose.prod.yml` pasa a Caddy `BASIC_AUTH_USER` y `BASIC_AUTH_HASH`: el ejemplo
  `caddy/site.d/basic-auth.caddy.example` las leía y, copiado tal cual, Caddy no arrancaba. Un test
  exige que el compose pase toda variable que lean los ejemplos de `site.d` y `admin.d`.
- `tests/unit/instance-mode.test.ts`: el caso «este repositorio no tiene `boundaries.local.json`» se
  salta en una instancia, donde el fichero existe por definición (fallaba en todas).

## [2.16.0] — 2026-12-14

Correcciones de despliegue, restauración y SEO que destapó una instancia real en producción local.
El contrato no cambia (**2.9.0**). Lo que una instancia debe revisar al actualizar está en
`docs/UPGRADE.md` §3.19.

### Fixed
- **Webhooks de WooCommerce a la URL interna del frontend.** WordPress rechazaba la entrega a
  `HEADLESS_FRONTEND_INTERNAL_URL` (host interno y puerto no estándar). `headless-config.php` permite
  ahora **solo** ese host y su puerto (`http_request_host_is_external`, `http_allowed_safe_ports`).
- **`invalid_wc_signature` tras cada entrega.** Era el *ping* sin firmar de WooCommerce
  (`webhook_id=N`), que se repite tras cada entrega mientras no reciba un 200. `/api/revalidate` y los
  webhooks de pedido lo responden con 200 `{ ping: true }`, sin efectos y con su `event` en el log
  (`isWooWebhookPing`).
- **`seo.robots: noindex,nofollow` del Control Center** ya cierra también el sitemap (índice y
  segmentos vacíos, sin caché) y quita la línea `Sitemap:` de robots.txt; el rastreo sigue permitido
  para que los buscadores lean el `noindex`. robots.txt permite `/api/media`.
- **Caddy: `header >-Server` no borraba la cabecera** (Caddy 2.11 añadía una cabecera `-Server`
  vacía y dejaba pasar `Server: Apache…`). Pasa a `header -Server` en el `Caddyfile` y en los tres
  ejemplos; `verify-security.sh` falla si se filtra el `Server` del origen, `X-Powered-By` o una
  cabecera `-server`.
- **`WARM_ROUTES` del CD llega a `warm-cache.sh`**, y las rutas por defecto se reducen a `/` (las
  anteriores daban 404 en un starter sin esas vistas).
- **`restore.sh`** acepta un `COMPOSE_FILE` con varios ficheros (`a.yml:b.yml`) y `--env-file`
  distinto de `.env`; un env file inexistente es un error.
- **Restaurar en un servidor nuevo dejaba el catálogo en 500.** Los plugins instalados desde zips de
  GitHub caían en carpetas con sufijo aleatorio. `setup.sh` reempaqueta el zip en una carpeta estable
  (`scripts/lib/repack-plugin-zip.php`) y retira las copias huérfanas; el nuevo
  `scripts/after-restore.sh`, que `restore.sh` ejecuta al final, limpia `active_plugins`, reactiva los
  plugins requeridos (o falla diciendo cuáles faltan), vacía la caché y revalida todas las etiquetas.
- **Next ya no guarda en caché errores de GraphQL.** WPGraphQL respondía 200 con `errors`; ahora una
  consulta (no mutación) con errores responde 500 (`graphql-protection.php`) y el cliente lanza un
  `GraphQLClientError` sin reintentos. El stub de CI hace lo mismo.
- **`setup.sh` borra el contenido de ejemplo** («Hola, mundo» y la página de ejemplo) en una
  instalación nueva.
- **Permisos de `./backups` y `uploads`:** el contenedor de copias y `setup.sh` comprueban que pueden
  escribir y, si no, abortan con el `chown`/`chmod` exacto (`docs/DEPLOYMENT.md`).
- **Tests en modo instancia:** sin `HWE_INSTANCE`, el repo se considera instancia si existe
  `tools/boundaries.local.json` (`tests/helpers/instance-mode.ts`).
- El guard de secretos ya no rechaza `PAYMENT_PROVIDER=noop` en producción cuando `ALLOWED_ORIGIN` es
  local (pruebas de producción en `localhost`).
- `llms.txt` omite las secciones vacías.

### Added
- **Puntos de extensión de Caddy sin copiar el `Caddyfile`:** `caddy/site.d/*.caddy` (dentro del sitio
  público) y `caddy/admin.d/*.caddy` (dentro del panel), de la instancia. Ejemplo de basic auth que
  deja fuera `/api/*`.
- Sin `ADMIN_DOMAIN`, Caddy sirve los estáticos de `/wp-includes/*` (lista blanca de extensiones) y
  `wp-tinymce.php`; el resto de `/wp-includes` da 404.
- Webhooks de producto `created` y `deleted` además de `updated`. Volver a ejecutar `setup.sh` ya no
  duplica los webhooks que existen (mismo tema y destino).
- `buildWhatsAppOrder` acepta un `formatAmount` propio.
- El servicio `wpcli` monta `./backups`.

## [2.15.1] — 2026-12-14

Solo pruebas: ni el código de producción ni el contrato (**2.9.0**) cambian.

### Fixed
- **Una instancia ya no ve fallar tests del núcleo por sus propios datos.** Los tests que leían
  `@/instance/registry` sin fijarlo usan ahora un registro mínimo del framework: con `entityPaths`,
  `publicPaths`, `hosts`, `ogCards` o `referralCookieDays` propios fallaban enlaces de categoría, alcance
  del envío gratis, tarjetas sociales, cookie de referido y hosts de tienda. Siguen leyendo el registro
  real, a propósito, la comprobación estricta de las redirecciones (`proxy-redirects.test.ts`) y la de
  tramos reservados (`landings-reserved-segments.test.ts`).
- **La cascada de tokens ya no depende de `globals.css`** (zona gris): se prueba sobre una hoja fija
  con la forma de la del starter. La hoja real solo se contrasta si declara un tema oscuro por `.dark` y
  `HWE_INSTANCE` no vale `true`, con los colores leídos de ella.
- **Contrato con WooGraphQL:** el analizador del test cortaba la cabecera de la consulta en el `) {` de
  `productCategories(first: 20) {` cuando la plantilla de ficha lleva `{category}`. Se añade ese caso.

## [2.15.0] — 2026-12-14

Contrato **2.9.0**, aditivo: plantillas de ruta por entidad, redirecciones de legado con 410 y en un
solo salto, y el modo «Únicamente pagos por WhatsApp» (apagado por defecto). Sin cambios incompatibles:
sin los campos nuevos todo funciona como en v2.14 (`docs/UPGRADE.md` §3.17 y §3.18).

### Added
- **Plantillas de ruta por entidad (`InstanceRegistry.entityPaths`).** Una instancia declara la ruta pública
  de la ficha y de la categoría con marcadores (`{ product: "/shop/{category}/{slug}", category:
  "/shop/{slug}" }`). Un único helper puro (`lib/instance/entity-paths.ts`) la resuelve y lo usan
  `productHref`/`categoryHref`, el sitemap, `llms.txt`, IndexNow, la reescritura de enlaces del blog y los
  banners (que también reconocen la forma de la plantilla), las exclusiones del sitemap
  (`isEntityPathAnnounced`) y los tramos reservados de las landings. `{category}` es la categoría **hoja**
  del producto (con varias hojas, la de menor id, con el evento `catalog.entity_path_category_ambiguous`);
  las consultas solo piden `productCategories` cuando la plantilla lo necesita. Se valida al cargar: marcador
  desconocido, sin `{slug}`, `/api`, un idioma, una ruta del núcleo o un tramo de `publicPaths` abortan con un
  mensaje claro. Sin el campo, todo es igual que en v2.14.
- **Rutas retiradas (410).** Una regla de `InstanceRegistry.redirects` admite `gone: true` (sin `to`): el
  proxy responde 410 con `X-Robots-Tag: noindex`, caché de una hora y una página HTML mínima y
  autocontenida que la instancia personaliza con datos (`goneResponse`: título, mensaje, enlaces y colores).
- **Rutas con extensión de una web anterior en WordPress** (`/wp-login.php`, `/xmlrpc.php`,
  `/wp-sitemap.xml`, `/sitemap_index.xml`, `*-sitemap*.xml`, `/wp-admin/*`, `/wp-content/*`,
  `/wp-includes/*`, `/wp-json/*`) entran en el matcher del proxy, pero solo actúan si casan con una regla
  del registro; sin regla pasan como antes.

### Changed
- **Barra final en un solo salto.** `skipTrailingSlashRedirect` en `next.config.mjs`: el proxy quita la barra
  final con el mismo 308 que aplicaba Next (consulta incluida), y una URL de legado con barra
  (`/producto/x/`) llega a su destino con un único 301 (o 410) en vez de 308 + 301.
- Los tests del núcleo que vigilan ficheros del starter (vistas privadas de `robots.txt`, segmentos
  reservados, iconos de la landing de producto, QR del 2FA, formularios de HubSpot, Client Components) se
  saltan si el fichero vigilado no existe: una instancia que retira el starter ya no los ve fallar.
- **«Únicamente pagos por WhatsApp»** (`payments.whatsapp_only`, subopción del link de pago por WhatsApp,
  apagada por defecto). Tienda sin checkout: el carrito se envía por WhatsApp al número de Redes
  (`social.whatsapp`) con precios, enlaces a las fichas y total, y no se crea pedido. Saludo opcional
  (`payments.whatsapp_only_greeting`) y aviso en wp-admin si falta el número. El BFF falla cerrado:
  `POST /api/store/checkout` y `POST /api/payments/create` responden 409 `reason: "whatsapp_only"`
  (`x-hwe-closed-by` en `contract/bff.openapi.json`). Núcleo: `isWhatsAppOnly(config)`,
  `lib/checkout/whatsapp-order.ts` (mensaje y URL `wa.me`) y `formatOrderItemsForMessage` con importe y
  enlace opcionales. Starter: «Enviar pedido por WhatsApp» en el carrito y `/checkout` redirige al carrito.
  Mensajes nuevos en `cart.whatsappOrder` (`docs/FRONTEND_CONNECT.md` §A.2, `docs/UPGRADE.md`).

## [2.14.0] — 2026-12-11

**Tiendas por host** (contrato **2.8.0**, aditivo y apagado por defecto: sin `HWE_HOSTS` todo funciona como
antes; `docs/HOSTS.md`, `docs/UPGRADE.md` §3.16) y endurecimiento de `/wp-content/*` en Caddy. Sin cambios
incompatibles. **Al actualizar:** recrear el contenedor `caddy`, volver a copiar `caddy/admin.caddy.example` si
se usa el panel en su propio host y revisar que no haya `.php` inesperados en `uploads/` (`docs/UPGRADE.md`
§3.15).

### Added
- **Acceso por concesión, endurecido.** Historial de solicitudes y decisiones con autor obligatorio; campo del
  requisito en el producto y la categoría (que heredan sus subcategorías); los medios subidos antes del
  requisito se mueven a la carpeta restringida; ranura `hwe_memberships_product_visible`. Lo oculto tampoco
  sale por `include`/`post__in`, `wp/v2/media` (también con `_fields`), `wp/v2/product_cat?post=`, el feed,
  las rutas de membresías ni las lecturas con las claves de WooCommerce.
- **Correo de una tienda enlazado a su host.** Con `HWE_HOSTS` en WordPress, `hwe_email_frontend_base()` usa
  el primer host de la tienda del pedido; la instancia lo cambia con el filtro `hwe_email_frontend_base`.
- **Tiendas por host (`HWE_HOSTS`).** Un despliegue sirve varias tiendas, cada una en su host. El proxy
  responde 404 a los hosts desconocidos, cada tienda sirve su lista blanca (`InstanceRegistry.hosts`) y sus
  páginas se reescriben al árbol `app/hwe-scope/[locale]/[scope]/` de la instancia, que no se sirve por su URL.
  El ámbito sale siempre del `Host` (también en las rutas con punto) y WordPress solo cree `X-HWE-Scope` con el
  secreto interno. La ISR del host principal no cambia.
- **Rutas con punto por host y modo cerrado:** `robots.txt` sin ningún `Allow` en un host cerrado; sitemap,
  `llms.txt`, `indexnow.txt` y `security.txt` por host; IndexNow solo anuncia lo que WordPress marca como
  anunciable (`hwe_product_announceable`).
- **Cookies, sesión y orígenes por host:** solo la sesión se comparte con `COOKIE_DOMAIN`; en un host cerrado,
  cookies `__Host-` y sin dominio; borrado doble para migrar; origen permitido = el del propio host.
- **Datos de compra por tienda:** pedidos (`_hwe_scope` y aislamiento en `wc/v3/orders`), carrito con
  `Cart-Token` propio del host, favoritos, libreta y dirección de la cuenta (`hwe-scope-data.php`).
- **Medición por ámbito:** `measurementAllowed`; sin medición, ni CAPI, ni contexto de seguimiento, ni aviso
  externo, ni Sentry; CSP sin analítica en el host cerrado.
- **Correos por tienda:** filtros `hwe_email_*` (base de enlaces, marca, colores y remitente).
- **Ranuras «solo quitan»:** `hwe_memberships_discount_applies`, `hwe_memberships_free_delivery_allowed`,
  `hwe_loyalty_event_earns`, `hwe_loyalty_product_bonus_allowed`.
- **Catálogo por ámbito** (`hwe-scope-catalog.php`): cada tienda solo lista y lee sus productos y categorías;
  más vendidos y reclamar el pedido de invitado, también por ámbito.
- **Acceso por concesión** (`hwe-access.php`): requisito `session` o `grant` por tienda, producto o categoría;
  lo que no se puede ver es oculto en todas las vías y no se compra; concesiones con estados, motivo, aprobación
  manual o automática, pantalla en el panel, exportación y borrado; `/api/access` y `runInStore` (catálogo con la
  sesión y sin caché compartida); medios restringidos solo en el host de su tienda (`uploads/hwe-restricted/`).
- **Caddy:** `caddy/store.caddy.example`, `caddy/store-closed.caddy.example` y comodín opcional
  (`CADDY_IMAGE`, `CADDY_DNS_TOKEN`, `caddy/certs/`).

### Fixed
- **Seguridad: rutas REST con otras mayúsculas.** WordPress empareja las rutas sin distinguir mayúsculas y
  `hwe-bff-only` comparaba la ruta tal cual: `/wp-json/WC/Store/v1/cart` o `/HWE/v1/Auth/login` llegaban a la
  Store API y a la autenticación sin el secreto del BFF. Ahora se comparan en minúsculas (también los guardas
  de tiendas por host y acceso).
- **Borrado de cookies tras la fusión de Next.** Al juntar las cookies de `cookies()` con las de la respuesta,
  Next vuelve a parsear estas y descarta `Max-Age=0`; las opciones de borrado llevan también una fecha pasada
  (`expires`), así que la cookie se borra en vez de quedarse como cookie de sesión vacía.
- **Proxy · Con `COOKIE_DOMAIN`, la renovación del token dejaba una segunda cookie de acceso** solo del host y
  el borrado no alcanzaba la del dominio: `authCookie()` y `cookies.delete()` no usaban la política de cookies.

### Security
- **Caddy · El 404 de los `.php` en `uploads/` no se estaba aplicando.** Caddy reordena los `handle` hermanos
  por longitud de ruta y compilaba `handle /wp-content/*` antes que `@uploads_php` y que
  `handle /wp-content/uploads/*`, aunque en el fichero fueran después: un `.php` dentro de `uploads/` llegaba a
  Apache, y la medioteca salía con una hora de caché en vez de un año. Las reglas van ahora en un `route`
  dentro de un único `handle /wp-content/*`, que conserva el orden escrito. El 404 cubre también `.PHP` y el
  PATH_INFO (`x.php/algo`), que Apache ejecuta igual.
- **Caddy · Fuera de `uploads/`, `/wp-content/*` solo publica assets de navegador.** `file_server` servía
  cualquier fichero que no fuera `.php` (README de plugins, fixtures JSON, `composer.json`, `phpunit.xml.dist`,
  `debug.log`…). Ahora hay una lista blanca (`css js mjs map png jpg jpeg gif webp avif svg ico woff woff2 ttf
  otf eot mp4 webm mp3 ogg`, más el CSV de ejemplo que WooCommerce enlaza en el importador de impuestos) y el
  resto, incluidos los dotfiles y las carpetas, responde **404**. Los `.php` siguen yendo a Apache.
- **Caddy · Carpetas privadas de `uploads/` cerradas.** `wc-logs/`, `woocommerce_uploads/`,
  `woocommerce_transient_files/`, `wc-imports/` y los dotfiles responden **404**: WooCommerce las protege con
  `.htaccess`, que Caddy no lee, así que se servían a quien acertara el nombre. El resto de la medioteca no
  cambia. Con el método de descarga «Solo redirigir», los productos descargables dejan de bajar: usa «Forzar
  descargas».
- **Panel en su propio host.** `caddy/admin.caddy.example` aplica lo mismo; antes mandaba a Apache todo lo que
  no fuera un estático, `.php` de `uploads/` incluidos.

## [2.13.2] — 2026-12-02

Une la línea 2.13 con los parches de seguridad de la v2.12.1 (bloque [2.12.1], más abajo): `cross-spawn`,
`glob`, `minimatch` y `terser` en el frontend, y WooCommerce 11.3.0 y WPGraphQL 2.27.1 en `setup.sh`. Añade el
permiso de medición por servicio en el pedido y corrige el token de verificación que volvía a la URL y el procedimiento para subir plugins en una instancia ya
desplegada. Sin cambios incompatibles ni de contrato. **Al actualizar:** los plugins de una instancia ya
desplegada se suben en el servidor y se termina con `wp wc update` (`docs/UPGRADE.md` §3 y §3.14).

### Added
- **Medición · Permiso por servicio de servidor en el pedido.** El pedido pasa a guardar el permiso
  de medición **por servicio de servidor y con su base**, no un `consent` binario, y la Conversions
  API de Meta lo respeta. El checkout acepta en `tracking` un campo opcional `permissions` (hoy solo
  `{ meta }`) con base `opt_in` (la persona aceptó) u `opt_out_default` (sin decisión, bajo un modelo
  opt-out declarado por la instancia); `consent` y `locale` no cambian. El pedido guarda
  `_hwe_tracking_permissions` (JSON acotado con lista blanca de servicios y bases) cuando llega el
  campo, y `_hwe_tracking_consent` sigue siendo `accepted`/`declined` por `consent` (un permiso solo
  publicitario sin aceptación general vale `declined`). Al leer, sin el meta nuevo se deriva del
  antiguo (`accepted` → `meta: opt_in`); un valor corrupto o un servicio/base desconocidos cuentan
  como sin permiso.
- **El núcleo sigue siendo opt-in estricto por defecto:** sin `permissions`, el comportamiento es
  idéntico al anterior. La base `opt_out_default` solo la honra el servidor si la instancia la
  habilita expresamente con la variable de entorno `HWE_TRACKING_OPT_OUT_DEFAULT` (interruptor del
  servidor, nunca `NEXT_PUBLIC_`); sin ella, un `opt_out_default` recibido se trata como sin permiso.
  Con `opt_in` el flujo no cambia; con `opt_out_default` se envía salvo que el registro de
  consentimientos tenga un rechazo posterior (y no se envía si no se puede comprobar). **La instancia
  es responsable de qué base declara y del marco legal que la permite**, y de la limitación: con
  `opt_out_default` y sin comprobante del registro, un rechazo entre el checkout y el envío no se
  puede verificar; la mitigación es registrar un comprobante antes del checkout
  (`docs/FRONTEND_CONNECT.md`, sección «Medición»). Sin cambios en el contrato del BFF
  (`contract/bff.openapi.json`).

### Fixed
- **Docs · actualizar plugins de una instancia desplegada sin tumbarla.** El procedimiento de
  `docs/UPGRADE.md` §3 los actualizaba con `docker exec hwe_wp_cron wp plugin update`, que corre como
  `33:33` sobre un `wp-content/plugins` de root: WordPress vaciaba la carpeta del plugin, no podía
  borrarla ni instalar la nueva versión y el plugin desaparecía (con WooCommerce, la tienda caída hasta
  restaurar). Ahora se hace con `wpcli --user 0`, respaldo previo de las carpetas, `chown` a `33:33` y
  reinicio de `wordpress` y `wp-cron`, con la restauración escrita por si falla.
- **Verificar email · el token vuelve a la URL tras `router.refresh()`.** `useScrubQueryParams` pasaba
  `window.history.state` a `replaceState`; esa entrada lleva la marca `__NA` del App Router, que da la
  llamada por propia y no actualiza su URL canónica. El `router.refresh()` posterior a verificar pedía
  la URL original y volvía a escribir `?token=…` en la barra (y en lo que leen las analíticas). Ahora
  pasa `null` y el App Router sincroniza su estado. Era una carrera latente (ya fallaba de forma
  intermitente antes de la línea 2.13), que en CI hacía fallar el e2e `verificar email con token`.
## [2.13.1] — 2026-11-23

### Fixed
- **Observabilidad · DSN de Sentry con ids largos.** El campo del Control Center y el parser del frontend aceptaban ids de proyecto de hasta 12 cifras y sentry.io ya los da de 16: un DSN real se descartaba como inválido. Ahora se admiten hasta 20.

## [2.13.0] — 2026-11-23

Sentry se activa pegando el DSN en HWE Control Center (Servicios y privacidad → Monitorización de errores), sin reconstruir: el navegador lo recibe en tiempo de ejecución por `GET /monitoring` (o el bloque opcional `<SentryRuntimeConfig />`) y envía por el túnel propio `/monitoring`, y el servidor Next lo lee de la config sin bloquear el arranque. Privacidad por defecto: sin cookies ni almacenamiento del navegador, sin IP ni datos de usuario y con un filtro de URLs, correos, teléfonos y tokens. Las instancias existentes no tienen que tocar su layout (UPGRADE §3.13). Contrato: campo nuevo `integrations.sentry_dsn` (tipo `sentry_dsn`).

### Added
- **Observabilidad · Sentry configurable desde HWE Control Center, sin reconstruir.** Nuevo campo
  `integrations.sentry_dsn` (Servicios y privacidad → Monitorización de errores), público como `meta_pixel_id`
  y en el contrato (`contract/config.schema.json`, tipo `sentry_dsn`). Al guardarlo empiezan a llegar a Sentry los
  errores del navegador y del servidor Next; vaciarlo los apaga. Solo se guarda un DSN bien formado con host
  `sentry.io` o un subdominio (un valor inválido conserva el anterior y el panel explica por qué); un Sentry
  autoalojado va por `SENTRY_DSN`, que manda sobre el panel y admite `http`, puerto, prefijo de ruta y cualquier
  clave (un valor ilegible se ignora con un aviso en el log). El navegador recibe el DSN en tiempo de ejecución por un
  canal de núcleo, `GET /monitoring` (solo `{"dsn": …}`, `Cache-Control: public, max-age=60`, sin cookies), que pide
  una vez por carga de página en su camino diferido. **Las instancias existentes no tienen que tocar su layout**;
  opcionalmente pueden ahorrarse esa petición con el bloque de datos de núcleo
  `<SentryRuntimeConfig />` (`components/ui/sentry-runtime-config.tsx`) en su `<head>`, que el starter ya incluye y
  que se pinta también sin DSN (`{"dsn":""}`) para que el navegador no pregunte (`docs/UPGRADE.md` §3.13). El
  servidor, el túnel y el GET usan una copia en memoria del DSN del CMS (5 min, como la config) que
  `/api/revalidate` vacía y relee al guardar el panel: el cambio se ve en la siguiente petición. Cambiar de proyecto con el proceso en marcha
  pausa los envíos del servidor hasta reiniciarlo (`docs/OBSERVABILITY.md` §2.1).
- **Túnel propio `/monitoring`**, siempre presente e inerte (204) sin DSN: solo acepta envelopes del proyecto
  configurado (mismo host y proyecto), con tope de 512 KiB y 60 envíos por IP y minuto, y reenvía a la ingesta de
  ese DSN sin la IP, las cookies ni la autenticación del visitante. Fuera del matcher de `proxy.ts`; la CSP no cambia
  (`connect-src 'self'`).
- **Source maps opcionales:** con `SENTRY_ORG`, `SENTRY_PROJECT` y `SENTRY_AUTH_TOKEN` en el build se suben y se
  borran del artefacto. Nuevos build args opcionales en `frontend/Dockerfile` y `docker-compose.prod.yml` (el token
  es un `ARG` sin `ENV`); `SENTRY_DSN` y `SENTRY_TRACES_SAMPLE_RATE` pasan también al entorno del contenedor.

### Changed
- **Sentry, privacidad por defecto (sin consentimiento de cookies).** Filtro común en `beforeSend`,
  `beforeSendTransaction` y `beforeBreadcrumb` (navegador, servidor y edge): sin usuario, sin cookies ni cabeceras,
  sin query string ni fragmento en ninguna URL, y correos, teléfonos (también con espacios, guiones, puntos o
  paréntesis, con o sin prefijo de país) y valores tipo token redactados; lo que pasa de 6 niveles de anidación se
  aplana a texto y se limpia, nunca sale crudo.
  `sendDefaultPii: false`, trazas a 0 salvo `SENTRY_TRACES_SAMPLE_RATE` / `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE`
  (antes 0,1 en producción), `browserTracingIntegration` con `linkPreviousTrace: "off"` y Replay opt-in: el SDK no
  escribe cookies ni almacenamiento. Sentry no entra en los servicios con consentimiento (es monitorización técnica).
- **`@sentry/nextjs` ya no se sustituye por un stub en el navegador sin DSN de build** (se borra `sentry-noop.ts`):
  el DSN puede llegar del panel. El SDK sigue fuera del JS inicial (chunk aparte, solo se pide con DSN); el JS
  inicial de `/` pasa de 229,5 a 231,3 kB gz por el filtro y el arranque. `withSentryConfig` solo envuelve la config
  cuando hay credenciales de source maps (ya no crea el túnel).

## [2.12.1] — 2026-12-02

Parches de seguridad, sin cambios de contrato. El gate de `npm audit` vuelve a pasar: `cross-spawn`, `glob`,
`minimatch` y `terser` suben a las versiones mínimas que arreglan los avisos del 2026-12-01 (ninguno llegaba al
runtime: son de `eslint` y del build). `setup.sh` fija WooCommerce 11.3.0 y WPGraphQL 2.27.1. **Al actualizar:**
el frontend llega con su imagen; los plugins de una instancia ya desplegada hay que subirlos en el servidor y
ejecutar `wp wc update` (`docs/UPGRADE.md` §3.14).

### Security
- **Dependencias del frontend · el gate de `npm audit` vuelve a pasar.** Dos avisos publicados el 2026-12-01 lo
  rompían: `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m, crítico: inyección de órdenes al lanzar `.bat`/`.cmd`, solo en
  Windows) y `minimatch` 11.0.3 (GHSA-cf2h-pxjq-68xw, alto: compilación cuadrática con patrones largos, más
  GHSA-c859-jr93-m5j4 y GHSA-hqmv-qgp3-jx75). Ninguno llegaba a producción: `cross-spawn` solo lo usa `eslint`, y
  `glob`/`minimatch` solo corren en `next build`, bajo `@sentry/bundler-plugins`, con patrones del propio plugin. Los
  `overrides` de `frontend/package.json` pasan a `glob` 14.0.6 (GHSA-qxr8-q827-836c), `minimatch` 11.0.8 y
  `@isaacs/nonrecursive-glob-match` 1.1.0 (la 11.0.8 lo pide así); `cross-spawn` 7.1.0 y `terser` 5.51.3
  (GHSA-6jpm-p5cq-9q44; solo lo usa el minimizador de webpack y el build es con Turbopack) cambian solo en el lockfile.
  Son las versiones mínimas que arreglan cada aviso, todas con más de 72 h y del mantenedor de siempre. Sigue abierto
  `minimatch` 10.2.5 bajo `@typescript-eslint/typescript-estree`: es moderado, solo de desarrollo, y no tiene
  arreglo en 10.x; se cierra al subir `typescript-eslint`.
- **WordPress · WooCommerce 11.3.0 y WPGraphQL 2.27.1.** `backend/scripts/setup.sh` y `docs/COMPATIBILITY.md` dejan
  WooCommerce 11.2.1 y WPGraphQL 2.25.0. WooCommerce 11.3.0 corrige CVE-2026-125801 (condición de carrera, CVSS 6.5,
  al alcance de cualquier cliente registrado). WPGraphQL 2.27.1 corrige CVE-2026-109703 (exposición de datos sin
  autenticar, 5.3) y CVE-2026-123707 (Contributor+, 2.2); `hwe-bff-only` ya cerraba GraphQL a todo lo que no fuera
  el BFF o las IPs de la integración. Son las versiones mínimas que arreglan cada aviso. Validado en una pila
  limpia con `verify-modules.sh all` y consultas de catálogo por WooGraphQL 1.0.3. **Al actualizar:** el merge no
  toca los plugins ya instalados; súbelos en el servidor y ejecuta `wp wc update` (`docs/UPGRADE.md` §3.14).

## [2.12.0] — 2026-11-19

WordPress usa la extensión nativa PhpRedis 6.3.0 para Redis Object Cache en vez de Predis (PHP puro), que costaba
del orden de decenas de milisegundos por petición en servidores modestos. `wordpress`, `wpcli` y `wp-cron` pasan a
imágenes propias (`backend/docker/wordpress`, `backend/docker/wp-cli`) sobre las mismas bases oficiales, con la
versión y la suma SHA-256 de phpredis fijadas. Sin `WP_REDIS_CLIENT`: el plugin la detecta solo y, sin la extensión,
sigue con Predis. Para actualizar hay que construir las imágenes (`build --pull wordpress wpcli wp-cron`) y recrear
los contenedores (UPGRADE §3.12); no hace falta vaciar la caché. Sin cambios de contrato.

### Changed
- **WordPress · Redis Object Cache con la extensión nativa PhpRedis en vez de Predis.** La imagen oficial no trae la
  extensión `redis` y el plugin caía a Predis (PHP puro): medido en producción, unas 42 llamadas a Redis por arranque
  de WordPress costaban ~40 ms por petición, y el BFF hace muchas. `wordpress`, `wpcli` y `wp-cron` pasan a imágenes
  propias construidas en el servidor (`hwe-wordpress:<dev|prod>` sobre `wordpress:7.1-php8.4-apache` y
  `hwe-wp-cli:<dev|prod>` sobre `wordpress:cli-php8.4`, `pull_policy: build`, Dockerfiles en `backend/docker/`), las
  dos con PhpRedis 6.3.0 fijado por versión y SHA-256 del archivo de PECL. No se define `WP_REDIS_CLIENT`: el plugin
  detecta la extensión solo y, si faltara, sigue con Predis (forzarla sería un error fatal sin ella). Claves, valores,
  `WP_REDIS_PREFIX` y el *flush* selectivo no cambian. **Al actualizar:** `docker compose build --pull wordpress wpcli
  wp-cron` y recrear `wordpress` y `wp-cron`; no hace falta vaciar la caché. `docker compose pull` ya no renueva la
  base de WordPress: lo hace `build --pull` (`docs/UPGRADE.md` §3.12). Fijado por
  `frontend/tests/unit/wordpress-images.test.ts`.

## [2.11.0] — 2026-11-19

Menos vueltas a WordPress por vista. La ficha pide el producto y los niveles de membresía una sola vez por render;
login, 2FA, registro y checkout lanzan a la vez las llamadas independientes (el correo de verificación sale tras
responder) y el checkout fija propietario y metas del pedido en una sola escritura. `getPaymentSettings` comparte
la lectura en vuelo y sirve la copia caducada (con tope de 10 min) mientras refresca. El proxy deja de llamar a
WordPress en cada petición cuando el refresh token es rechazado (espera corta ligada al token; solo lo borra si
caducó). Nueva variable de build opcional `NEXT_ROUTER_STALE_DYNAMIC` (caché del router del cliente, opt-in);
`getCategory` acepta cuántos productos traer y las lecturas de la lista de deseos piden solo `id` y `meta_data`.
Se actualiza con un merge del tag y reconstruyendo la imagen del frontend. Sin cambios de contrato.

### Added
- **Router · caché del cliente para vistas dinámicas, opt-in (`NEXT_ROUTER_STALE_DYNAMIC`).** Con el defecto de
  Next (`staleTimes.dynamic` = 0), volver con un enlace a la cuenta, al carrito o a cualquier vista dinámica ya
  visitada rehace el render en el servidor, con todas sus lecturas a WordPress. La nueva variable de **build**
  (segundos, 1–300; `scripts/router-stale-times.mjs`) deja que el navegador reutilice esa vista durante ese plazo.
  Es opt-in porque solo es seguro si cada escritura del navegador contra `/api/*` que cambie datos pintados por el
  servidor termina en `router.refresh()`: el starter ya cumple —se añadió en el perfil, las direcciones (el
  checkout parte de ellas), el corazón de la lista de deseos, «Ya lo recibí» de la ficha y la verificación de
  correo— y una instancia debe revisar sus propias vistas antes de activarla (`docs/CONFIGURATION.md`). Un valor
  fuera de rango se ignora con aviso. Cableada en `frontend/Dockerfile`, `docker-compose.prod.yml` y
  `.env.example`. Sin la variable, la config de Next no cambia.

### Changed
- **Catálogo y membresías · `getProductBySlug` y `getMembershipLevels` memoizados por petición.** La ficha pide
  el producto desde `generateMetadata`, la página y sus secciones, y cada llamada era una consulta a WordPress:
  GraphQL va por POST y la memoización de `fetch` de Next solo cubre GET. Ahora los dos lectores van envueltos en
  `cache` de React (en `getProductBySlug`, la clave es siempre `(slug, idioma)` aunque se omita el idioma). Fuera
  de un render (Route Handlers) no cambia nada.
- **Pagos · `getPaymentSettings` con una sola lectura en vuelo y copia caducada mientras refresca.** Cada minuto,
  la primera petición que necesitaba la pasarela (crear el cobro, verificar un webhook) esperaba a WordPress, y
  las que llegaban a la vez lanzaban cada una su propia lectura de `/payments/credentials`. Ahora las lecturas
  simultáneas comparten una sola petición y, pasado el TTL (60 s), se sirve la copia en memoria al instante y se
  refresca detrás, pero solo hasta 10 minutos: una copia más vieja ya no se sirve sin antes esperar a WordPress
  (unas llaves cambiadas sin pasar por `/api/revalidate` no siguen cobrando con las de antes). Con WordPress caído,
  o respondiendo algo que no es la config, se sigue con la última lectura buena, reintentando como mucho cada 10 s
  en vez de en cada petición. De paso se cierra una carrera: una lectura que iba en vuelo cuando `/api/revalidate`
  vaciaba la caché (al guardar el Control Center) volvía a llenarla con los datos de antes del guardado.
- **Login, 2FA y registro · menos vueltas a WordPress en serie.** Tras abrir sesión, el carrito de la cuenta y el
  pedido de invitado (`syncAuthenticatedCart`, `claimGuestOrder`) se esperaban uno detrás de otro; ahora van a la
  vez en `login`, `verify-2fa` y `register` (cookies y recursos de WordPress distintos; la respuesta sigue
  esperando a los dos). Dentro de `syncAuthenticatedCart`, la libreta de la cuenta (wc/v3) se lee a la vez que el
  carrito en vez de después (nuevo `readDestinationAddresses` en `cart-destination.ts`, que `syncCartDestination`
  reutiliza). En `register`, la unicidad del documento y la del teléfono se consultan a la vez (las respuestas se
  evalúan en el mismo orden: el 409 del documento sigue ganando), la atribución del referido corre en paralelo
  con el auto-login, teléfono e identidad se guardan a la vez, y el correo de verificación sale en `after()`, ya
  respondida el alta. Ningún cambio de contrato ni de respuestas.
- **Checkout · menos vueltas a WordPress tras crear el pedido.** Con sesión, el BFF leía el pedido recién creado
  solo para comprobar su `customer_id` y luego hacía otra escritura con las metas (documento, medición). La
  respuesta de la Store API ya trae el `customer_id` con el que nació el pedido: si es el de la sesión no se lee
  nada, y si no lo es (o no viene) se fija en la MISMA escritura que las metas; si esa escritura falla, el
  propietario se fija aparte como antes. La marca de «pagado con puntos» sale de la respuesta de esa escritura
  (wc/v3 devuelve el pedido completo) y solo se lee el pedido si falló. Los importes de los extras de envío se
  leen a la vez que se crea el pedido. Los cargos (`fee_lines`, que no son idempotentes) siguen en su propia
  escritura y el paso a «En espera», que dispara los correos, sigue siendo lo último. El caso común (sesión, sin
  extras ni puntos) pasa de dos vueltas a una; con extras, de cuatro a dos. `StoreCheckoutResponse` declara
  `customer_id` (opcional; la respuesta ya lo traía).
- **Catálogo · `getCategory` acepta cuántos productos traer.** La consulta de la categoría resolvía siempre 24
  tarjetas de producto, también para una vista que pagina o filtra los productos por su cuenta y no las usa. Nuevo
  tercer argumento opcional `{ products?: number }`: sin él, 24 como hasta ahora; con `0`, la consulta omite el
  campo (`@include(if: $withProducts)`, comprobado contra WPGraphQL) y `products` vuelve vacío.
- **Lista de deseos · las lecturas del cliente piden solo su meta.** `GET /api/store/wishlist`, la lectura previa
  al alta o la baja y la vista `/account/wishlist` leían el cliente entero de wc/v3 (direcciones, avatar, rol…)
  para quedarse con `hwe_wishlist`. Ahora piden `_fields=id,meta_data`: en una cuenta de prueba local, 1061 → 327
  bytes. El trabajo de WordPress (arranque y carga del cliente) es el mismo; lo que se ahorra es serializar,
  transferir y parsear el resto.

### Fixed
- **Sesión · un refresh token que WordPress rechaza ya no se reintenta en cada petición.** El proxy solo retiraba
  la cookie de acceso: cada petición siguiente (documento, RSC, prefetch, `/api/*`) volvía a pedir
  `refreshJwtAuthToken` a WordPress con el mismo token, hasta que la cookie caducaba (30 días por defecto). Ahora,
  ante un rechazo —el resolver de la mutación corrió y devolvió `refreshJwtAuthToken: null` con errores, con 200,
  401 o 403— el proxy deja una cookie httpOnly corta de espera (`hwe_rt_wait`, 60 s, con la política de cookies
  del BFF y `COOKIE_DOMAIN`) ligada a ESE refresh token por una huella SHA-256 truncada, y mientras exista no
  pregunta (el visitante se ve anónimo). El refresh token **no se borra** por un rechazo: WordPress responde
  exactamente igual si le falta `GRAPHQL_JWT_AUTH_SECRET_KEY` o si no puede leer el secreto del usuario (un fallo
  de BD), y borrarlo cerraría la sesión de todos para siempre por un `.env` mal restaurado. Solo se borra, sin
  preguntar a WordPress, cuando el propio token dice que caducó (`exp`). Un login nuevo trae otro refresh token y
  la espera anterior deja de aplicar; el primer refresh correcto la retira. Un timeout, un fallo de red, un 5xx,
  un 429, un cuerpo sin `data` (el 404 de `hwe-bff-only` sin secreto interno) o el «Internal server error» de un
  resolver no dejan espera: el siguiente request reintenta, como antes. Evento `proxy.refresh_rejected` /
  `proxy.refresh_expired`.

## [2.10.0] — 2026-11-19

Menos carga en WordPress y menos superficie en el panel. Un visitante sin carrito ni sesión ya no abre una sesión de
WooCommerce en cada carga; los precios públicos de membresías van por caché y el refresco del JWT se deduplica. El
login oculto deja de filtrarse por `wp-signup.php`/`wp-activate.php` (también con PATH_INFO) y Caddy corta los ficheros
raíz de WordPress que el núcleo no usa. La CSP admite orígenes extra por despliegue (`CSP_EXTRA_*_SRC`, variables de
build nuevas y opcionales), `public/brand/*` se cachea un día, zod sale del JS del checkout y Next.js pasa a 16.4.6
(avisos GHSA-mfr8-8qww-v76h y GHSA-vc7v-qv4w-wrv8). Se actualiza con un merge del tag; hay que reconstruir la imagen
del frontend y recargar Caddy. Sin cambios de contrato salvo `x-hwe-rate-limit` en `GET /api/memberships/prices`.

### Added
- **CSP ampliable por despliegue (`CSP_EXTRA_SCRIPT_SRC`, `CSP_EXTRA_CONNECT_SRC`,
  `CSP_EXTRA_IMG_SRC`).** Los hosts autorizados por la CSP eran una lista fija del núcleo (o, con
  `CSP_ANALYTICS_PROVIDERS`, solo estrechable): una instancia que necesitaba un origen que el
  framework no conoce —audiencias de Google Ads, la pasarela de una Conversions API, una CDN
  propia— tenía que editar `csp-analytics.mjs`/`next.config.mjs` y arrastrar ese cambio en cada
  actualización. Ahora tres variables de **build** añaden orígenes a `script-src`, `connect-src`
  e `img-src` con validación estricta (`frontend/csp-extra-hosts.mjs`): solo `https://`, con
  comodín de subdominio (`https://*.ejemplo.com`) y puerto opcional; se descarta con aviso en el
  build cualquier otro valor (`*`, `http:`, palabras clave entre comillas, espacios, `;` —que
  colaría directivas enteras—, rutas o consultas) y el resto de la lista sí entra. **Sin las
  variables la cabecera es idéntica byte a byte**: no se amplía ningún host por defecto. La CSP
  pasa a construirse en una función pura (`frontend/csp-policy.mjs`) con pruebas de la cabecera
  exacta. Cableadas en `frontend/Dockerfile` (ARG antes de `COPY . .`),
  `docker-compose.prod.yml`, `.github/workflows/cd.yml` y `.env.prod.example`; documentadas en
  `docs/CONFIGURATION.md` y `docs/SECURITY.md`. El comodín exige al menos tres etiquetas y
  rechaza las segundas etiquetas conocidas bajo un ccTLD (`*.com.co`, `*.co.uk`), que
  autorizarían a todos los registros de un sufijo público entero; la lista es corta y no es la
  Public Suffix List, y `docs/SECURITY.md` avisa de que un sufijo público de más de dos
  etiquetas seguiría pasando.
- **Caché de un día para el arte de marca (`public/brand/*`).** `next.config.mjs` solo aplicaba
  cabeceras de seguridad, así que el `logo.svg` (y cualquier otro fichero de `brand/`, que
  versiona la instancia) se servía con el `max-age=0` de `public/` y cada visita lo revalidaba.
  Una regla propia para `/brand/:path*` responde `Cache-Control: public, max-age=86400,
  stale-while-revalidate=86400`, sin reglas por extensión (pisarían el `immutable` con el que
  Next sirve `/_next/static`). Contrapartida documentada en `docs/CUSTOMIZATION.md`: un logo
  reemplazado con el mismo nombre puede tardar hasta un día en verse.

- **Redes · `social.tiktok` en el Control Center, de punta a punta.** El panel no tenía TikTok y una tienda que
  vende por vídeo corto no podía declararlo: ahora el campo `social.tiktok` (solo usuario, sin URL ni `@`; varias
  cuentas separadas con « | ») se declara en `Schema.php` y llega por `/wp-json/hwe/v1/config` al `sameAs` del
  JSON-LD de la organización (`collectSocialSameAs`) y a los iconos del pie y de `/contact`. `normalizeUser`
  acepta también la URL pegada por error (`https://www.tiktok.com/@usuario`, con o sin `/video/<id>` detrás) y
  `buildUrl` arma `https://www.tiktok.com/@usuario`. Vacío por defecto: una tienda que no rellena el campo no
  publica ninguna cuenta. `contract/config.schema.json` regenerado.

### Changed
- **Membresías · `GET /api/memberships/prices` deja de amplificar la carga de WordPress.** La ruta es anónima y
  la llama cada listado o ficha con el módulo encendido: sin caché, cada petición era una lectura del catálogo
  (`/products?include=…` de la Store API) y con WordPress como cuello de botella se convertía en un amplificador.
  La rama sin sesión sirve ahora los precios por una caché corta **por id** (30 s) en dos niveles —memoria del
  isolate y Redis compartido, ambas fail-open y con el fallo registrado—, pide a la Store API solo los ids que
  faltan y comparte la lectura en vuelo entre peticiones simultáneas; la rama con sesión (la misma función que el
  carrito) no cambia. Además la **rama anónima** va acotada por IP con un rate-limit **no estricto** (600/60 s vía
  `rateLimit`, como el resto del módulo: sin Redis se sigue sirviendo) y responde 429 con `Retry-After`; la rama
  con sesión no gasta ese presupuesto (un listado que pide un id por tarjeta, o varios compradores tras CGNAT,
  agotaban un límite compartido y recibían 429 sin haber abusado). Se mantienen la forma de respuesta, el
  `Cache-Control: no-store`, el 400 de más de 50 ids y el `{items:[]}`.
  `contract/bff.openapi.json` regenerado con el límite de la ruta.
- **Sesión · el refresco transparente del JWT en `proxy.ts` se deduplica por refresh token.** Una página con
  varias peticiones simultáneas (documento, RSC, prefetch) enviaba N veces el mismo JWT caducado y cada una
  canjeaba el refresh token contra WPGraphQL: N llamadas para el mismo resultado, en el edge y en el camino de
  toda petición de página. Ahora el proxy comparte una promesa en vuelo por refresh token y la borra al
  resolverse —también si falla o expira—, así que un fallo no envenena el siguiente intento; las peticiones con
  tokens distintos siguen refrescando por separado, el timeout de 3 s se mantiene y el token no se registra en
  ningún log.

### Performance
- **El checkout ya no arrastra zod a su bundle.** `destinationFromAddress`
  (`lib/shipping/destination.ts`) descartaba un pin mal formado con `locationSchema`
  (`lib/validation/address.ts`), el único importador de zod alcanzable desde un componente cliente
  del checkout: ~34 kB gz para validar dos números. Ahora usa `parseGeoPoint`
  (`lib/validation/light.ts`), la **única fuente** de la regla (número finito, latitud ±90,
  longitud ±180, nunca `(0, 0)`, objeto plano); `locationSchema` se construye sobre ese guard y
  sigue disponible para el BFF, con tests que fijan que ambos aceptan y rechazan exactamente lo
  mismo. Un pin inválido devuelve ahora un único error en `location` («Ubicación inválida.») en
  vez de errores por campo `lat`/`lng`. Sirve a cualquier instancia: el ahorro es del JS inicial
  de todo checkout, no de una tienda concreta.

### Fixed
- **Carrito · un visitante sin carrito ya no abre una sesión de WooCommerce en cada carga.**
  `GET /api/store/cart` lo pide el `CartProvider` a todo el que abre la web, también a los
  rastreadores, y cada lectura llamaba a la Store API sin caché y persistía el `Cart-Token`: cada
  visitante anónimo —y cada robot— creaba una sesión de WooCommerce y gastaba ~1 s de CPU de
  WordPress (con diez visitas simultáneas, medianas de 10 s y respuestas 502). Ahora, sin cookie
  `hwe_cart` y sin sesión válida, la ruta responde 200 con la forma canónica del carrito vacío
  (`currency_*`, totales, medios de pago, direcciones) y **sin `Set-Cookie`**: esa forma se lee una
  sola vez de la Store API sin token y se guarda en memoria del proceso con TTL de cinco minutos y
  single-flight; con la copia caducada se sirve al instante y se refresca en segundo plano
  (stale-while-revalidate), y un fallo con copia aplaza el siguiente intento 30 s (backoff), así
  que con WordPress saturado o caído no se encola una lectura ni su timeout de 10 s por visitante;
  sin copia, el error es el de siempre. Con cookie o con sesión el comportamiento no cambia, el
  rate-limit de lectura sigue aplicándose antes de todo y la primera alta
  (`POST /api/store/cart/items`) sigue creando el token. Documentado en
  `docs/FRONTEND_CONNECT.md` (carrito).

### Security
- **Login oculto · `wp-signup.php` y `wp-activate.php` ya no delatan el slug.** En sitio único esos dos ficheros
  raíz de multisite hacen `wp_redirect( wp_registration_url() )`, y esa URL pasa por el filtro `site_url` de
  `hwe-login-slug`, así que el `Location` salía con `/<slug>?action=register`: un escáner podía descubrir el login
  oculto con un simple GET, sin probar credenciales. El mu-plugin les responde ahora **404 sin `Location`** (en
  multisite los deja intactos, que allí son el formulario de alta) y `verify-security.sh` lo comprueba (sección 5,
  con `HWE_LOGIN_SLUG`). Apache ejecuta además esos ficheros por **PATH_INFO** (`/wp-login.php/x`,
  `/wp-signup.php/x`): el 404 exacto no bastaba —el formulario de login salía en `/wp-login.php/x` y el registro
  redirigía con el slug—, así que la comparación es por segmento de ruta y el script cubre las variantes con `/x`.
  Además, `Caddyfile` y `caddy/admin.caddy.example` responden 404 a los siete ficheros raíz que el núcleo no usa
  (`xmlrpc.php`, `wp-signup.php`, `wp-activate.php`, `wp-links-opml.php`, `wp-trackback.php`, `wp-mail.php`,
  `wp-comments-post.php`), también con `/*` detrás, antes de Apache; en el host del panel eran el camino directo a
  WordPress y, con slug, ese host corta también `/wp-login.php` y `/wp-login.php/*`. `wp-signup.php` y
  `wp-activate.php` responden 404 **siempre**: el framework es de sitio único y un multisite detrás de este Caddy
  perdería el alta. El mismo script comprueba ahora las cabeceras de seguridad y el login en la ruta real del slug,
  no en `/wp-login.php` (que con el slug activo responde 404 por diseño).
- **Next.js 16.4.6.** `next` y `eslint-config-next` pasan de 16.4.1 a 16.4.6 (versión exacta), que
  corrige GHSA-mfr8-8qww-v76h y GHSA-vc7v-qv4w-wrv8, los dos avisos moderados de `npm audit` que
  afectaban a ≤16.4.4. El parche de cabeceras ISR se volvió a comprobar sobre 16.4.6: mismo
  `ORIGINAL_LOOP` en `dist/` y `dist/esm` y `SUPPORTED_NEXT` actualizado, y `docs/COMPATIBILITY.md`
  queda al día. Sin cambios de contrato ni de configuración.

## [2.9.1] — 2026-11-15

Corrección de las imágenes del CMS que renderiza un componente de cliente (la URL que precargaba el navegador
no era la que se pintaba) y de una cabecera `Permissions-Policy` que Chrome ya no reconoce. Sin variables nuevas
ni cambios de configuración: se actualiza con un merge del tag. Hay una ruta nueva, `GET /api/media/[...path]`
(`contract/bff.openapi.json`), y hay que reconstruir la imagen del frontend.

### Fixed
- **Imágenes · `CmsImage` daba una URL distinta en el servidor y en el cliente.** Reescribía la URL de la
  medioteca con `wpMediaInternalUrl`, que lee `WORDPRESS_INTERNAL_API_URL` (variable de servidor). En SSR el
  `<img>` y su `<link rel=preload>` salían como `/_next/image?url=http%3A%2F%2Fwordpress%2F…`; cuando el mismo
  componente se renderizaba en el cliente (tarjetas dentro de un Client Component) la variable no existía y la URL
  quedaba pública, así que `priority` precargaba una URL que la imagen pintada no usaba («preloaded but not used
  within a few seconds»), se descargaban dos veces las imágenes prioritarias, había discrepancia de atributos entre
  servidor y cliente y el HTML público exponía el host interno. Ahora `CmsImage` da a `next/image` la ruta relativa
  `/api/media/<ruta bajo uploads>` (`cmsMediaSrc`, pura: no lee el entorno, mismo resultado en ambos lados) y la
  nueva ruta `GET /api/media/[...path]` descarga el original del origen interno cuando el optimizador la pide.
  Se descartaron `rewrites()` (se evalúan al construir y `WORDPRESS_INTERNAL_API_URL` llega vacío al build por
  defecto), un `loader` con la URL pública (el optimizador de Next 16 no permite traducir el host al descargar) y
  pasar la URL resuelta desde cada Server Component (no cubre un cliente que se hidrata). La ruta no toma nunca un
  host de la petición (destino = origen interno + `/wp-content/uploads/` + segmentos validados), rechaza `..`,
  separadores y vacíos, y solo devuelve imágenes raster: ni SVG ni otros archivos. Tope de 25 MB (413 si WordPress
  lo declara o el cuerpo lo supera; sin límite por IP, porque el optimizador pide las imágenes de una página desde
  la misma dirección y daría falsos 429), una redirección de WordPress responde 404 sin seguirse, el
  `Content-Length` es el del cuerpo enviado y no el de WordPress (con `content-encoding` no coincide) y
  `Cache-Control: public, max-age=2592000` (30 días, igual que `minimumCacheTTL`). `cmsMediaSrc` conserva el
  `?ver=` de la URL de origen (la clave de caché del optimizador es la URL entera: un archivo reemplazado con el mismo
  nombre cambia de versión y se rehace); la ruta lo ignora. Como Next 16 solo admite imágenes locales sin cadena
  de consulta, `images.localPatterns` autoriza `/api/media/**` con `?ver=` y conserva el defecto (`**` sin consulta)
  para el resto; sin ello `/_next/image` respondía 400. Sin cambios de variables ni de
  configuración; `wpMediaInternalUrl` se mantiene para los fetch del propio servidor (p. ej. el icono de marca). Una
  URL con la ruta `/wp-content/uploads/` de un host ajeno ya no se pasa tal cual: se trata como un medio propio
  (antes `next/image` la rechazaba con 400 salvo que su host estuviera en `remotePatterns`). Un SVG
  no pasa por la ruta ni por el optimizador: `CmsImage` conserva su URL tal cual, como `next/image` ya lo servía
  sin optimizar.
- **Seguridad · `Permissions-Policy` sin `browsing-topics=()`.** Google retiró la API de Topics y el resto de
  Privacy Sandbox, y Chrome respondía «Unrecognized feature» en consola a cada carga sin que la directiva hiciera
  nada. Los avisos de `attribution-reporting`, `private-aggregation`, `join-ad-interest-group` y `run-ad-auction`
  no salen de las cabeceras del framework (ni de `next.config.mjs` ni del Caddyfile): los emiten iframes de
  terceros (Google Ads, Meta) con su propio atributo `allow`.

## [2.9.0] — 2026-11-10

Correcciones de lo que apareció al revisar los logs de una tienda real tres días después de abrirla: la
primera petición tras arrancar ya no toma un Redis sano por caído, `NEXT_IMAGE_MIN_CACHE_TTL` deja de ser una
variable sin efecto en Docker y un despliegue con poca CPU puede quitar AVIF con `NEXT_IMAGE_FORMATS`. Sin
cambios de contrato con las instancias: se actualiza con un merge del tag. Para usar las dos variables de
imagen hay que reconstruir la imagen del frontend (son de build).

### Added
- **Imágenes · `NEXT_IMAGE_FORMATS` elige los formatos de `/_next/image`.** `images.formats` estaba fijo en
  `["image/avif", "image/webp"]` y un despliegue con poca CPU no podía quitar AVIF. Medido con sharp 0.35 (el de
  Next), una imagen de catálogo WebP de ~100 KB, 2 núcleos (`taskset -c 0,1`), calidad 75 y anchos 640/1080/1920:
  AVIF tarda 0,34/0,63/1,1 s por variante frente a 66/123/235 ms de WebP (≈5x, no ≈3x como decía el comentario del
  config, medido con 4 vCPU), y 6 variantes a la vez, 3,3 s frente a 0,6 s; el AVIF ahorra un 34-37 % de bytes. Mientras
  sharp ocupa los hilos de libuv, el DNS de la descarga del origen espera en la misma cola (con 24 AVIF en curso, una
  resolución tardó 13 s; con 24 WebP, 2 s), y esa descarga tiene un plazo fijo de 7 s que Next 16 no expone:
  esa es la causa más probable del `504` «upstream response timed out» (mecanismo medido en aislamiento; no reproducido en un contenedor real). La variable admite una lista separada por comas (`webp`,
  `avif` o sus tipos MIME; el orden es el de preferencia); los valores no válidos se ignoran con un aviso y, si no
  queda ninguno, se usa el defecto. **Sin la variable, nada cambia** (AVIF + WebP). Es una variable de **build**
  (la imagen `standalone` hornea la config): `docker-compose.prod.yml` y el `Dockerfile` la pasan como build arg.
  Lógica en `frontend/scripts/image-formats.mjs`; test en `tests/unit/image-formats.test.ts`. No se expone
  `experimental.imgOptTimeoutInSeconds`: es el plazo de sharp *por codificación* (no cuenta la espera en cola; 24 AVIF
  en paralelo con 7 s terminaron todas) y no tiene relación con ese 504.

### Fixed
- **Imágenes · `NEXT_IMAGE_MIN_CACHE_TTL` no tenía ningún efecto en Docker.** La config la lee en `next.config.mjs`,
  pero la imagen `standalone` hornea esa config al construir (`server.js` lleva el objeto resuelto como literal y
  no vuelve a evaluar `process.env`), y la variable no estaba ni como `ARG` del `Dockerfile` ni en los `build.args`
  del compose: ni siquiera llegaba al contenedor. Un valor en el `.env` se ignoraba en silencio (el defecto de 30
  días coincidía con lo que se esperaba, así que no se notaba). Ahora se pasa como build arg, igual que
  `NEXT_IMAGE_FORMATS`; vacía conserva el defecto. Un test nuevo en `deploy-config.test.ts` exige que **toda**
  variable de `process.env` que lea `next.config.mjs` (salvo `CI` y `NODE_ENV`) sea `ARG` del Dockerfile y
  build arg del compose, para que no vuelva a pasar con la siguiente.
- **Redis · la primera petición tras arrancar ya no se salta el rate-limit (ni el anti-replay, la revocación…).**
  Síntoma: una sola vez por arranque, con Redis sano, el log del frontend traía `rate_limit.redis_error`
  (`op: count`, «Stream isn't writeable and enableOfflineQueue options is false») y esa petición pasaba sin
  límite. Causa: `getRedis()` crea el cliente en el primer uso y, con `enableOfflineQueue: false`, ioredis rechaza
  todo comando hasta que el socket llega a `ready` (unos milisegundos); el consumidor lo tomaba por una caída y
  degradaba. Lo compartían todos los consumidores (rate-limit, idempotencia, anti-replay de webhooks de pago,
  revocación de tokens, 2FA pendiente, locks…), y `/api/health` informaba `redis: "down"` en la primera sonda.
  Arreglo en un solo sitio, `lib/redis/client.ts`: el cliente retiene los comandos que llegan durante la primera
  conexión hasta `ready`, hasta el primer fallo de conexión o hasta `REDIS_STARTUP_GRACE_MS` (1,5 s), lo que ocurra
  antes. El plazo es único por cliente, no por comando: con Redis caído de verdad (conexión rechazada o cortada)
  los comandos siguen fallando al instante y la política de degradación no cambia (rate-limit fail-open, memoria en
  modo `strict`). Test: `tests/unit/redis-startup.test.ts`, con el ioredis real contra un servidor RESP en proceso
  (sin Redis ni Docker).

### Security
- **Dependencias · `glob` ≥ 14.0.2 bajo `@sentry/bundler-plugins` (GHSA-3g3m-2fjr-6pw4).** La versión 13.0.6 que
  arrastra `@sentry/nextjs@10.76.2` permitía saltarse la cancelación por `AbortSignal` y seguir recorriendo el
  sistema de ficheros tras el tiempo límite (aviso moderado, solo en la fase de build que sube los source maps). En
  vez de subir `@sentry/nextjs` a la 11 (cambio de mayor y publicada hace días), `frontend/package.json` fija con
  `overrides` `glob` 14.0.3 y, debajo, `minimatch` 11.0.3 y `@isaacs/nonrecursive-glob-match` 1.0.3: la
  llamada que hace el plugin (`glob.glob(patrones, { absolute, nodir })`) es la misma. Se eligieron las versiones
  más recientes con al menos 10 días de antigüedad y del mantenedor original (`minimatch` 11.0.5 y `nonrecursive-glob-match`
  1.1.0 llevaban dos días). Cuando `@sentry/nextjs` publique una 10.x con `glob` parcheado, el `override` se puede quitar.

## [2.8.0] — 2026-11-08

Primera release con lo aprendido de poner una tienda real en producción: la pila de producción deja de
perder la caché de Redis y de acumular imágenes, el BFF no deja que un proxy guarde el token CSRF ni el
carrito de nadie, el sitio publica `security.txt` y el Control Center se pliega y se traduce desde el propio
panel. Sin cambios de contrato con las instancias: se actualiza con un merge del tag.

### Added
- **`/.well-known/security.txt` (RFC 9116).** Ruta nueva (`app/.well-known/security.txt/route.ts`, builder
  puro en `lib/seo/security-txt.ts`) con `Contact: mailto:` del correo legal del Control Center (Legal →
  Correo), `Expires` renovado solo (180 días, truncado al día), `Preferred-Languages` con los idiomas del
  sitio y `Canonical`. Sin correo válido o con la config degradada responde 404. Una instancia que quiera
  otro contacto (o publicar otro descriptor en `/.well-known/`, p. ej. el de su servidor MCP) añade su
  propia ruta bajo `app/.well-known/<nombre>/` y la declara `owner: instance` en
  `tools/boundaries.local.json`; el núcleo no necesita un punto de extensión para eso.

### Fixed
- **Despliegue · Redis de `docker-compose.prod.yml` no podía guardar su instantánea.** Síntoma: el log del
  contenedor `redis` repetía cada ~6 s `Failed opening the temp RDB file temp-<pid>.rdb ... Permission denied` y
  `Background saving error`, `INFO persistence` daba `rdb_last_bgsave_status:err` y `rdb_changes_since_last_save`
  no dejaba de crecer; el sitio seguía funcionando (`--stop-writes-on-bgsave-error no`) pero cada reinicio
  perdía la caché (ISR, rate-limit, object cache). Causa: con `cap_drop: [ALL]` el entrypoint de la imagen no
  puede soltar privilegios (necesita `SETUID`/`SETGID`), así que Redis corría como root **sin**
  `CAP_DAC_OVERRIDE` y no escribía en `/data`, propiedad de `redis`. Arreglo: el servicio corre con
  `user: redis`; el propietario del proceso coincide con el del volumen y no se devuelve ninguna capacidad
  (se descartó `cap_add`). Un test de `deploy-config` fija `user`, `cap_drop: ALL` y `read_only`. Migración: un
  `docker compose up -d redis` basta (los volúmenes existentes son de `redis`); un `dump.rdb` de root con modo
  `600` impide arrancar y se corrige con `chown` o se borra (`docs/DEPLOYMENT.md`, «Persistencia de Redis»).
- **Despliegue · `cache-prune` no purgaba nunca la caché de imágenes.** Corría como root con `cap_drop: [ALL]`
  sobre `next_cache`, cuyos ficheros son del usuario del frontend (uid 1001): sin `CAP_DAC_OVERRIDE`, el
  `find -delete` daba `Permission denied`, y como `2>/dev/null` descartaba el error y el bucle seguía, nada
  avisaba de que `/app/.next/cache/images` crecía sin límite. Arreglo: el servicio corre con `user: "1001:1001"`
  (el `nextjs` del Dockerfile; sin devolver ninguna capacidad) y los errores de `find` salen al log del
  contenedor como `[cache-prune] ERROR find: ...`. Un test de `deploy-config` fija el uid, `cap_drop: ALL`, la
  ausencia de `cap_add` y que el uid coincida con el del Dockerfile. No requiere migración: `docker compose up -d
  cache-prune`.
- **SEO · el nodo `WebSite` del JSON-LD ya no declara `SearchAction`.** Google retiró el cuadro de búsqueda
  de los sitelinks en noviembre de 2024: la marca no tenía efecto y apuntaba a un `?search=` que el
  catálogo no necesita anunciar. `ecommerce.search_enabled` sigue gobernando la búsqueda de la tienda.
- **BFF · `/api/csrf` y `GET`/`DELETE /api/store/cart` responden `Cache-Control: private, no-store`.** Son por
  navegador y llevan `Set-Cookie` (`hwe_csrf`, `hwe_cart`); Next no pone `Cache-Control` a un Route Handler
  dinámico, así que un CDN o proxy sin reglas propias podía guardar el token o el carrito de una persona y
  servírselo a otra. Recogido de una instancia en producción.
- **SEO · `llms.txt` sin enlaces relativos.** El núcleo ya compone sus enlaces con URL completa, pero el
  copy de `llms.txt` vive en i18n (`llms.pages.*.text`) y una instancia puede añadir líneas con enlaces
  propios (`[Garantía](/garantia)`): un agente que lee el fichero fuera del sitio no sabe resolverlos.
  `buildLlmsTxt` pasa ahora el resultado por `absolutizeLinks`, que antepone `brand.url` a los enlaces
  markdown de ruta raíz (`//host` y las URLs absolutas no se tocan).
- **`www` → apex en un solo salto.** `http://www.<dominio>` iba primero a `https://www` (redirección
  automática de Caddy) y de ahí al apex. El bloque de `www` del `Caddyfile` declara ahora las dos
  direcciones (`http://` y `https://`), así que redirige directo con un 301. Comprobado contra
  `caddy:2.11`. Si la instancia cambia el apex a `www`, invierte los dos bloques.
- **Rendimiento · la compresión pasa a Caddy (zstd).** Con la de Next activa, Next gzipeaba antes de llegar
  al proxy y Caddy no recomprime una respuesta ya codificada: ningún navegador recibía zstd, que en el HTML
  de una portada de 866 KB pesa 87 KB frente a 147 KB del gzip de Next. `next.config.mjs` fija
  `compress: false` y el `Caddyfile` codifica con `zstd { level better }` y `gzip 7` (medido: el nivel por
  defecto de Caddy deja esa portada en 106 KB con el mismo coste de CPU). Quien sirva el frontend SIN el
  Caddy del framework (`next start` a pelo) recibe las respuestas sin comprimir y debe comprimir en su
  proxy. Recogido de una instancia en producción.
- **Seguridad · la cookie `NEXT_LOCALE` lleva `Secure` en producción.** next-intl la fija desde el proxy y
  desde el navegador sin ese atributo. `routing.ts` declara ahora `localeCookie` con `secure` calculado en
  `i18n/locale-cookie.ts`: activo en producción salvo que `NEXT_PUBLIC_SITE_URL` sea `http://` (pila de
  pruebas, `next start` en local). Mismo `name` y `sameSite` de siempre. Una instancia que haya tocado
  `routing.ts` debe conservar esa línea.
- **`/favicon.ico` ya no da 404.** Navegadores, lectores de feeds y el rastreador de favicons de Google lo
  piden aunque el `<head>` declare el icono. Nueva ruta `app/favicon.ico/route.ts` que sirve el mismo icono
  de marca que `icon.tsx` (el del sitio de WordPress o el generado), en PNG. Una instancia con un
  `favicon.ico` estático propio borra la ruta (no pueden coexistir).
- **SEO · la home tiene una sola forma de URL, sin barra final.** Next emite la canónica, `og:url` y
  `hreflang` de la home como `https://tienda.example` (reduce `/` a `origin`), mientras sitemap, miga de
  pan y `llms.txt` la daban como `https://tienda.example/`. Todo el núcleo compone ahora las URLs absolutas
  con `absoluteSiteUrl` / `absoluteLocalized` (`lib/seo/urls.ts`), que quitan la barra de la home; la de un
  idioma con prefijo ya era `/en`. Una instancia que fije la URL de su home a mano debe usar esa forma.
- **SEO · `robots.txt` con la guarda `HWE_NOINDEX`.** Antes servía `Disallow: /` a todos y los
  rastreadores de vista previa de enlaces (facebookexternalhit/Facebot, Twitterbot, LinkedInBot,
  Slackbot, WhatsApp, TelegramBot, Discordbot, Pinterestbot…) no podían leer la página ni su `og:image`:
  las tarjetas al compartir un sitio en prelanzamiento salían sin imagen. Ahora esos agentes
  (`LINK_PREVIEW_AGENTS`, única lista, en `app/_robots/build.ts`) pueden leer las páginas públicas, con las
  vistas privadas vetadas; el grupo `*` (buscadores y bots de IA) sigue en `Disallow: /`, y `noindex` por
  meta y `X-Robots-Tag` no cambia. En desarrollo sigue todo vetado.

### Changed
- **Imágenes · `next/image` sirve AVIF si el navegador lo acepta** (`images.formats: ["image/avif",
  "image/webp"]`), WebP si no. Medido con 18 casos reales: -27 a -41 % de bytes (mediana -33 %) con menos
  distorsión que el WebP. El coste es CPU del servidor, una vez por variante (~3x el de WebP) y luego
  `minimumCacheTTL` la sirve sin tocar sharp: en un VPS pequeño, el primer barrido del catálogo es más
  lento. Para volver a solo WebP, quita `image/avif` de la lista. Recogido de una instancia en producción.
- **El Control Center se pliega y se traduce desde el propio panel.** Cada sección de pestaña y cada
  subgrupo anidado (sedes, credenciales de pasarela, cada landing, sus secciones y preguntas…) es un
  `<details>` nativo: las secciones de primer nivel abren de serie y los subgrupos arrancan plegados. Bajo
  «Guardar configuración» hay un botón «Abrir todo» / «Colapsar todo» que actúa sobre la pestaña activa y
  cuya etiqueta sigue el estado real; el estado de cada pestaña se recuerda en el navegador, lo que tiene el
  foco o un control inválido se abre solo, y un cambio sin guardar dentro de un bloque cerrado lo marca con
  un punto (en la cabecera del bloque y en la pestaña). Sin animación de apertura. Cada pestaña con campos
  traducibles ofrece un conmutador «ES | EN» con los idiomas reales (`brand.locale` e `i18n.locales`): en el
  idioma por defecto se ven los campos base; en uno secundario, solo la variante `<clave>_<idioma>` de cada
  texto, con el original encima como referencia, y lo que no se traduce se esconde. Todos los campos siguen
  en el formulario y en el mismo orden del DOM, y sin JavaScript se ve todo. Una tienda monolingüe no ve el
  conmutador. **No cambia ningún dato:** rutas del esquema, `name` de los inputs, guardado,
  `/wp-json/hwe/v1/config` y `contract/` quedan idénticos. Atributos de presentación nuevos, solo admin y
  documentados en `Schema.php`: `locale` y `variant_of` (los pone el esquema en cada variante traducible), y
  en un grupo `slots.keys`, `summary`, `master`, `blocks` y `switcher`, y en un campo `show_if`.
- **Landings: una landing a la vez y el molde en orden de página.** La pestaña muestra el «Registro de
  landings» y un selector «Editando» (la elegida va en la URL, `#landings/<id>`, y sobrevive al guardado; las
  demás siguen en el formulario). Cada landing se pinta como bloques plegables en el orden de la página —ajustes
  de la landing, hero, entradilla, secciones, cita, preguntas frecuentes, productos y cierre— cuyas cabeceras
  resumen su estado sin abrirlos («Visible · Imagen a la izquierda · «Título»», «Oculta»). Solo se ve lo que
  aplica: un bloque con «Mostrar» apagado enseña únicamente el interruptor, la imagen de una sección solo con
  una disposición que la pinta (la segunda, solo con «Pareja en espejo») y, en Productos, la categoría solo
  con «Por categoría» y la selección manual solo con «Selección manual». Las secciones (hasta 5) y las
  preguntas (hasta 6) son huecos: se esconden los vacíos y «Añadir sección» / «Añadir pregunta» los va
  mostrando. El esquema conserva el orden de claves de siempre (el del dato y el de `/config`): el orden de
  página es solo de presentación.

## [2.7.0] — 2026-11-04

El panel de WordPress pasa a ser de la tienda. El Control Center se reorganiza por tareas en tres capas
sin cambiar ningún dato, el panel y el login llevan la marca de la instancia, el registro nativo de
WordPress queda cerrado y las membresías dejan de romper las capacidades del panel. Sin cambios
incompatibles de contrato; lo observable está en `docs/UPGRADE.md` §3.10.
`HWE_CORE_CONTRACT_VERSION` pasa a `2.7.0` (filtro nuevo `hwe_native_registration`).

### Changed
- **El Control Center se reorganiza por tareas y lleva la marca de la tienda.** La pantalla «HWE Config»
  pasa de hasta 18 pestañas en el orden del esquema a una navegación lateral en tres capas —*Negocio*
  (Tienda, Pagos, Envíos, Atención al cliente y, bajo «Módulos», Fidelización, Membresías, Landings y
  Banners), *Marca y visibilidad* (Marca, Buscadores e IA) y *Puesta en marcha* (Sitio e idiomas, Correo,
  Analítica y marketing, Servicios y privacidad, Copias de seguridad, Instancia)— con secciones que dicen
  para qué sirven. La prueba de correo y su vista previa pasan a «Correo». **No cambia ningún dato:** rutas
  del esquema, `name` de los inputs, guardado, `/wp-json/hwe/v1/config` y `contract/` quedan idénticos.
  El reparto es un dato del núcleo (`PanelMap`, aplicado por `PanelLayout`): un campo que el mapa no
  nombra —nuevo, de un módulo o de la instancia— cae en «Otros ajustes» de la pestaña de su clave raíz,
  con sus variantes traducibles pegadas, y el atributo `panel` del esquema sigue funcionando (ahora con una
  clave de pestaña o de raíz); los campos de entidad de marca del núcleo ya no lo usan. La barra de guardado
  marca las pestañas con cambios y avisa al salir sin guardar; la pestaña activa vive en la URL (`#pestaña`)
  y sobrevive al guardado. La piel sigue `DESIGN.md`: neutros y controles de wp-admin, y la marca de la
  instancia (`design.colors.brand`, `brand.logo`, `brand.name`) solo para estado activo, acción y foco, con
  caída a tinta o blanco si un color no llega a AA y reserva Orbit sin marca. `admin.css` pierde degradados,
  brillos, cristal, sombras de adorno y animaciones de entrada; el panel se usa a 782 px y 390 px.
- **El login del panel lleva la marca de la instancia.** `hwe-admin-branding` pinta el login con
  `brand.name` (o `brand.logo`) y `design.colors` del Control Center —fondo `surface`, formulario en
  `background`, botón en `brand`— y deja Orbit como un «Con HWE Orbit» pequeño al pie. Cada texto se
  comprueba contra su fondo (WCAG AA, 4,5:1) y el anillo de foco (contorno de 2 px) contra el
  formulario y la página (3:1); si un color no llega, cae a tinta, blanco o gris medio. Los avisos
  del login (y sus enlaces) toman el fondo y el texto del formulario y conservan el rojo y el verde
  de error y éxito del core. Sin logo y con el nombre de serie del esquema (`HWE-Orbit`), el login
  sigue siendo el de Orbit. Funciona igual bajo `HWE_LOGIN_SLUG`.

### Fixed
- **El registro nativo de WordPress queda cerrado; el del BFF sigue igual.** `setup.sh` activa
  `users_can_register` porque `registerUser` de WPGraphQL lo exige, y eso también abría el
  «Registrarse» del login del panel (también con `HWE_LOGIN_SLUG`) y `?action=register`, que creaban
  cuentas sin las validaciones, el rate-limit ni el consentimiento del BFF. El mu-plugin nuevo
  `hwe-native-registration.php` quita el enlace (y su separador « | »), devuelve `?action=register` al
  login con el aviso nativo y rechaza `register_new_user()` fuera de una petición GraphQL. Filtro nuevo
  `hwe_native_registration` para reabrirlo. `verify-security.sh` lo comprueba en vivo (sección 5, con
  `HWE_LOGIN_SLUG` si el login está en un slug).
- **Membresías: el CPT de niveles ya no registra las capacidades del módulo como meta capacidades.**
  `edit_post`/`read_post`/`delete_post` apuntaban a `hwe_memberships_manage`/`hwe_memberships_view`, y
  WordPress las guarda como alias de esas meta capacidades: cada `current_user_can()` sin ID de entrada
  (menú, guardas del panel) acababa en `map_meta_cap( 'delete_post' | 'read_post' )`, con el aviso
  `_doing_it_wrong` en cada pantalla del panel (que con `display_errors` rompe las redirecciones) y
  `do_not_allow` incluso para el administrador. Ahora solo se declaran las primitivas; los permisos por
  nivel no cambian.

## [2.6.0] — 2026-11-02

Cierra los huecos que encontró la primera instancia al integrar la 2.5.0. Las imágenes que el BFF lee
por wc/v3 vuelven a cargar en un sitio `http` (y el doctor lo comprueba), la capa de datos del cliente
expone los fallos que antes se perdían, el contrato de máquina describe bien los tipos propios, las
rutas públicas y los límites, y los tests y E2E del núcleo dejan de marcar como deriva la redacción y
los rediseños de la instancia. Sin cambios incompatibles de contrato; lo observable está en
`docs/UPGRADE.md` §3.9. `HWE_CORE_CONTRACT_VERSION` pasa a `2.6.0` (filtro nuevo
`hwe_contract_field_schema`).

### Added
- **`tools/doctor.mjs` comprueba las imágenes del BFF (check 8).** Pide `/api/store/products` (WPGraphQL)
  y su forma `?include=` (wc/v3) y pasa cada `image.sourceUrl` por el `/_next/image` del propio
  frontend: un 400 es una URL que no casa con `remotePatterns` (`WORDPRESS_PUBLIC_URL`). Habría
  detectado el esquema `https` de la medioteca en un sitio `http`.

- **`BffError.body`: el cuerpo entero del error del BFF.** `readBff` (y con él `authApi` y
  `usePlaceOrder`) conserva los campos propios de la ruta (`reason`, el estado de un pedido…) que
  antes se perdían; un checkout que explica el fallo ya no tiene que releer la respuesta. Nuevo
  parámetro opcional al final del constructor: la firma anterior sigue valiendo.
- **`useCartStore()` expone el fallo, no solo su texto.** `failure` es lo que lanzó la última
  mutación (un `BffError` con estado, código y cuerpo en las de serie, o el fallo propio de una
  acción de `run`) y `readError` el fallo de la última lectura del carrito, que antes se tragaba.
  `error` sigue siendo el texto. `cartApi` lanza `BffError` con el mismo mensaje que antes.
- **`useCartStore()`: las mutaciones devuelven `Promise<boolean>`, `afterAdd` y `run(…, { silent })`.**
  `addItem`, `updateItem`, `removeItem`, `clear`, cupones, tarifa y destino resuelven `true` si el
  servidor las aceptó (antes `void`). `<CartStoreProvider afterAdd>` ajusta el carrito dentro del
  alta, antes de darla por buena y de `onItemAdded` (si falla, el alta vale y su error queda en
  `failure`). `run(acción, { silent: true })` deja un fallo propio solo en `failure`, sin `error`.
- **`authApi.verifyTwoFactor` admite el código de recuperación** (`{ recoveryCode }` en lugar del
  TOTP), que `/api/auth/verify-2fa` ya aceptaba.
- **`authApi.logout()` devuelve `true` si cerró la sesión.** Antes ignoraba la respuesta: un 403 o
  un 429 dejaban las cookies puestas y la vista no podía saberlo.
- **Filtro `hwe_contract_field_schema`: el tipo JSON de un tipo de campo propio.** `wp hwe contract
  instance-types` sacaba `unknown` para cualquier tipo de la instancia; ahora la instancia declara su
  JSON Schema (escalares, uniones, `enum`, `array`, `object`) y sale tipado en TypeScript y en
  `config-schema`. Solo se consulta para tipos sin traducción del núcleo. Los tipos del núcleo
  `image`, `file`, `pairs` y `product_multiselect`, que se publican como texto, salen ya como
  `string` (`contract/config.schema.json` regenerado).

### Fixed
- **Las imágenes que el BFF lee por wc/v3 vuelven a cargar en un sitio `http`.** `wcFetch` manda
  `X-Forwarded-Proto: https` para que WooCommerce acepte las credenciales ck/cs por la red interna, y
  WordPress pasaba entonces las URL de la medioteca a `https://`: `next/image` las rechazaba («hostname
  … is not configured») en todo lo que sale de `/api/store/products?include=` (búsqueda, colecciones,
  recientes, lista de deseos). El nuevo mu-plugin `hwe-media-scheme.php` devuelve al esquema de
  `siteurl`/`home` las URL de adjuntos, `srcset` y el placeholder de WooCommerce, solo en peticiones
  con el secreto interno y solo cuando el sitio está declarado `http`. En producción no cambia nada.
- **`signed-routes.test.ts` analiza el AST, no el texto.** Una ruta de webhook que NO verificaba la
  firma pasaba si un comentario citaba `verifyHmacSignature(…)`, y una correcta fallaba si un
  comentario citaba `revalidateTag(…)` o si verificaba con un envoltorio propio de la instancia.
  Ahora cuentan las llamadas reales, también a envoltorios locales o importados que llaman a un
  verificador del núcleo (`tests/helpers/route-signature.ts`).
- **`bff-openapi.mjs --include-instance` describe bien las rutas de la instancia.** Una ruta
  `instanceRoute({ public: true })` salía con `x-hwe-csrf: true` (no aplica `guardMutation`): ahora
  `x-hwe-csrf: false` y `x-hwe-public: true`. Lista `OPTIONS` y anota `x-hwe-rate-limit` (nombre,
  límite, ventana y `strict`, con las constantes del módulo resueltas) en todas las rutas, también
  en `contract/bff.openapi.json`. Lee también los límites en constantes del módulo (con `as const`, `...spread` y
  aritmética como `15 * 60`) y las llamadas directas `rateLimit(clave, límite, ventana)`.
- **Los tests del núcleo ya no fijan la redacción de la instancia.** `messages/**` es de la instancia,
  pero `lib/memberships/{describe,format,server}`, `lib/loyalty/describe`, `lib/analytics/services`,
  `api/memberships/history` y `app/_llms/build` comparaban con las frases del starter: cambiar una
  frase obligaba a editar un test del núcleo (deriva en `upgrade-check`). Con `HWE_INSTANCE=true`
  esas aserciones se omiten (`tests/helpers/starter-copy.ts`) y se sigue comprobando la forma; en el
  framework se ejecutan igual que antes.
- **Los E2E del starter (`frontend/tests/e2e/*.spec.ts`) pasan a zona gris.** Recorren vistas de
  la instancia y su CI no los ejecuta, pero `upgrade-check` marcaba como deriva del núcleo un spec
  adaptado a un rediseño (`blog.spec.ts`). Siguen llegando con cada release; un choque se decide a
  mano (`docs/UPGRADE.md` §1).
- **`upgrade-check` juzga con la frontera de la release que entra.** Usaba el `boundaries.json` que ya
  tenía la instancia: cuando una release reclasificaba una ruta (como los E2E de arriba), la primera
  actualización seguía avisando de una deriva que ya no lo era. Ahora lee el manifiesto de la ref
  (más el `boundaries.local.json` de la instancia).
- **La suite PHP del núcleo pasa con `HWE_INSTANCE=true` exportado.** `CheckAntiInstanceTest`
  heredaba el entorno, y una instancia que exporta el interruptor (Vitest lo necesita) apagaba la
  puerta que el test comprueba: 9 fallos. El test fija ahora el interruptor por caso.

## [2.5.0] — 2026-11-02

Conectar una instancia deja de exigir leer toda la documentación y escribir herramientas propias. El
contrato se publica en formatos que lee una máquina (`contract/`), las instancias tienen sitio
reservado para sus rutas BFF (`app/api/instance/**`) y una capa de datos del cliente en el núcleo, y
el alta, el diagnóstico y la comprobación de actualizaciones son comandos del framework. Sin cambios
incompatibles; los cambios observables están en `docs/UPGRADE.md` §3.8. `HWE_CORE_CONTRACT_VERSION`
pasa a `2.5.0`.

### Added
- **Frontera núcleo/instancia en un solo manifiesto (`tools/boundaries.json`).** Lo leen la regla de
  ESLint y la nueva comprobación de actualización; un test exige que todo fichero versionado tenga
  dueño y que `docs/UPGRADE.md` §1 no diverja. Una instancia declara sus rutas propias en
  `tools/boundaries.local.json`.
- **`node tools/upgrade-check.mjs vX.Y.Z`.** Prueba el merge de una release en una rama temporal sin
  tocar el árbol, avisa de los archivos del núcleo editados en la instancia y clasifica cada
  conflicto (instancia, zona gris, núcleo). Sustituye a los scripts que cada instancia escribía por su
  cuenta, que no conocían `components/**` y fallaban con cambios del starter.
- **Contrato legible por máquina en `contract/`.** `config.schema.json` (JSON Schema de `/config`,
  generado desde `Schema.php` con los grupos de `loyalty`, `memberships` y `shipping`) y
  `bff.openapi.json` (OpenAPI 3.1 de las rutas del BFF con las guardas de cada método), fijados por
  `ContractTest.php`, `contract-config.test.ts` y `contract-bff.test.ts`. `wp hwe contract
  config-schema` da el de una pila concreta, `wp hwe contract instance-types` genera los tipos de
  `SiteConfig.instance` (ya no se escriben a mano) y `tools/contract/graphql-introspection.mjs` vuelca
  el esquema GraphQL.
- **Capa de datos del cliente en el núcleo (`lib/client/*`).** `useCartStore` / `CartStoreProvider`
  (el estado del carrito con el orden de las mutaciones resuelto y `run` para mutaciones propias),
  `authApi` (login con 2FA, registro, recuperación, salida), `usePlaceOrder` / `checkoutApi` (un
  envío a la vez e `Idempotency-Key` estable en los reintentos) y `BffError` con los errores por
  campo. Las vistas del starter (`cart-context`, formularios de auth, checkout) pasan a usarlos y se
  quedan solo con lo visual; su API no cambia.
- **Rutas BFF de la instancia en `app/api/instance/**` con `instanceRoute`.** Carpeta reservada que
  hereda del proxy el trato de `/api` (Origin, JWT, sin idioma, fuera de robots) y un envoltorio con
  las guardas del núcleo en su orden (módulo, flag, `guardMutation`, sesión, `no-store`, errores).
  Los webhooks de la instancia van en `/api/instance/webhooks/<nombre>`, exentos de Origin y
  obligados a verificar su firma, y las rutas públicas de máquina (un servidor MCP, por ejemplo) en
  `/api/instance/public/<nombre>`, exentas de Origin y sin acceso a la sesión. Antes, las instancias colgaban sus rutas de `app/[locale]/`, donde
  next-intl las reescribía y el proxy no les aplicaba la barrera de Origin.
- **`tools/create-instance.sh`: alta de una instancia con un comando.** Automatiza las secciones 2–7 de
  `docs/CREATE_INSTANCE.md` (entorno y puertos, secretos, `instance.config.json`, plugin `hwe-instance-<slug>`
  y override de Docker con `--plugin`; pila y comprobación con `--up`). Idempotente, con `--dry-run`. Prueba:
  `tools/tests/create-instance.test.sh`.
- **`tools/doctor.mjs`: comprobación de integración contra una pila levantada.** Siete checks: origen de
  `brand.url` frente al frontend, salud del BFF, token CSRF, recuperación de contraseña (un 5xx indica el
  origen mal configurado), robots y sitemap (404 y redirecciones), JSON-LD de la primera ficha de producto y
  404 real frente a «soft 404». Sin dependencias; sale con 1 si hay algún fallo. Prueba:
  `frontend/tests/unit/doctor.test.ts`.

### Fixed
- **`generate-secrets.sh` escribe `HWE_REVALIDATION_SECRET` también en `frontend/.env.local`.** Solo lo
  ponía en la raíz y, en modo híbrido, el BFF se quedaba con el placeholder: WordPress (`hwe-bff-only`)
  respondía 404 a todo. Si la raíz ya tiene uno propio, se reutiliza sin rotarlo.

## [2.4.0] — 2026-10-30

La versión salta a 2.4.0 para coincidir con `HWE_CORE_CONTRACT_VERSION`; no hubo una 2.3.0. Cada sitio
elige su esquema de color y el tema oscuro funciona con `system`. La API gana pedidos paginados con
totales y filtros, exclusión de productos en el listado, identificadores estables en referidos y
direcciones, y tablas en `richtext`. Llegan los controles de SEO para el lanzamiento, y las pantallas
de último recurso dejan de enseñar mensajes técnicos. Sin cambios incompatibles; los cambios de
comportamiento observables están en `docs/UPGRADE.md`.

### Added
- **Guía para repartir los mensajes de cliente por tramo de ruta** (`docs/FRONTEND_BUILD.md`). Con el
  catálogo del starter (unos 17 KB) no compensa repartirlos; una instancia con un catálogo mayor tiene
  el procedimiento y la prueba que evita las claves crudas.
- **Esquema de color configurable (`design.color_scheme`: `system`, `light`, `dark`).** No todos los sitios
  tienen tema oscuro. Con un esquema fijo el servidor pinta clase, `color-scheme` y `<meta>`: sin parpadeo
  ni diferencias al hidratar, sin leer `localStorage` ni `prefers-color-scheme`, y sin selector de tema.
  Publicado en `/config`; por defecto `system`, sin cambios en el HTML. `lib/config/color-scheme.ts`,
  `components/ui/color-scheme.tsx` e `InstanceRegistry.colorSchemeFallback` para cuando WordPress no responde.
- **`GET /api/store/products?exclude=1,2,3` y `getProducts({ exclude })`.** Excluye ids del listado en la
  consulta, de modo que las páginas salen completas. Es una ruta pública: acepta hasta 100 ids, los
  normaliza para no multiplicar entradas de caché, solo resta de lo ya público y gasta el presupuesto
  común por IP. Sin el parámetro, la consulta no cambia.
- **Ventana de la cookie de referido configurable (`InstanceRegistry.referralCookieDays`).** Entero de 1
  a 365; sin el campo, los 30 días de siempre. Va en el registro y no en el Control Center porque la
  escribe el proxy, que corre en edge y no consulta la config. Un valor inválido cae a 30 días con el
  evento `instance.referral_cookie_invalid`. `HWE_CORE_CONTRACT_VERSION` pasa a `2.4.0`.
- **Pedidos del cliente paginados con totales y filtros.** `getCustomerOrdersPage` (`lib/account/data.ts`)
  devuelve `{ orders, total, totalPages }` con filtros `status`, `after`, `before` y `_fields`, sobre un
  nuevo `wcFetchPage` que conserva `X-WP-Total` y `X-WP-TotalPages`. Ya no hace falta leer el historial
  entero para paginar o filtrar la lista de la cuenta. `getCustomerOrders` y `wcFetch` no cambian.
- **Identificador estable en los referidos de la API.** `GET /api/loyalty/referrals` publica en cada
  fila un `id` opaco (huella con la sal del sitio y ligada a quien consulta, nunca el id de usuario):
  sirve de clave de lista y para no repetir filas al paginar. Campo nuevo, sin cambios incompatibles.
- **El campo `richtext` admite tablas.** `RichTextType` guarda `table`, `caption`, `thead`, `tbody`,
  `tfoot`, `tr`, `th` y `td`, con solo `scope`, `colspan` y `rowspan`; `sanitizeHtml` conserva
  `caption`, `tfoot` y esos atributos. Antes un `<table>` escrito en el panel se guardaba como texto
  corrido y se perdía sin aviso. Sin estilos ni manejadores: ambas capas siguen con lista blanca.
- **SEO listo para lanzar: controles por contenido, migración, staging e IndexNow.**
  - Caja SEO del editor (entradas, páginas, productos, categorías): «Ocultar de buscadores»
    (`seoNoindex`: `noindex, follow`, fuera del sitemap, `llms.txt` y del índice) y «URL
    canónica» (`seoCanonical`, solo absoluta http/https). Frontend: `lib/seo/entity-index.ts`.
  - Redirecciones 301 de la web anterior como datos en `InstanceRegistry.redirects`, exactas o
    de prefijo (`/producto/*` → `/products/*`), aplicadas por el proxy antes del idioma y
    validadas en CI con el registro real (`lib/instance/redirects.ts`).
  - `HWE_NOINDEX=true` (staging), leída en ejecución: robots.txt `Disallow: /` (la ruta pasa a
    dinámica) y `X-Robots-Tag: noindex, nofollow` en cada página, sin tocar el Control Center;
    con el panel en noindex y sin la guarda, el log avisa (`seo.site_noindex`).
  - IndexNow con `INDEXNOW_KEY`: el webhook `product.*` anuncia la ficha a Bing/Yandex en
    lotes; la clave se sirve en `/indexnow.txt`.
  - `/products/archive`: índice A-Z de todas las fichas, enlazado desde la tienda y cada
    categoría, para que ninguna ficha dependa solo del sitemap.
  - Product JSON-LD con SKU real, GTIN (`Product.hweGtin`, campo nativo de WooCommerce 9.2+),
    galería, precio tachado (`StrikethroughPrice`) y `BackOrder`; `lastmod` real en el
    segmento `catalogo` del sitemap.
  - Verificación de Bing (`seo.bing_site_verification`) y lista SEO del lanzamiento en
    `docs/GO-LIVE.md` §6 bis.
- **Páginas propias y exclusiones del sitemap por la instancia (`InstanceRegistry.sitemap`).**
  Una instancia puede añadir sus vistas al segmento `paginas` y retirar del sitemap y de
  `llms.txt` rutas del núcleo, de legal o de landings declarando solo datos en
  `frontend/src/instance/registry.ts`: `pages` (ruta interna, `changeFrequency` opcional —def.
  `monthly`— y `priority` opcional —def. 0.5—, expandidas a todos los idiomas con alternates y
  x-default, con la URL pública de `publicPaths`) y `exclude` (rutas internas exactas o un
  prefijo con `/*`). Ya no hace falta editar `app/_sitemap/entries.ts` ni `_llms/build.ts`. La
  validación es fail-soft (una entrada mal formada se descarta con el evento
  `instance.sitemap.invalid_entry`) y sin el campo nada cambia. Sin cambios incompatibles;
  `HWE_CORE_CONTRACT_VERSION` pasa a `2.3.0`.

### Changed
- **Fuente de los titulares de correo.** Con `design.typography.font_heading` vacío (el valor por
  defecto), los titulares usan la pila del cuerpo, como dice el panel, en lugar de Georgia. Con una fuente
  con nombre, la reserva sigue siendo serif, y el filtro nuevo `hwe_email_heading_font_fallback` permite
  elegir otra: una marca con titulares sans-serif evita que salgan en serif en casi todos los clientes.
- **El país base de WooCommerce sigue a `ecommerce.country` al guardar.** Una tienda de otro país
  se quedaba con `ES` en WooCommerce → Ajustes → General y calculaba impuestos y tarifas de envío
  contra el país equivocado. Ahora, al guardar la config (también desde `wp hwe setup`), si el
  país del panel es un código ISO de dos letras mayúsculas y no coincide con el nativo, se escribe
  el nuevo valor sin provincia. Si el país ya coincide se conserva la provincia (`CO:ANT`); un
  valor vacío o inválido no toca nada. **Una tienda con el país nativo distinto lo verá alineado
  al siguiente guardado.** La zona de envío que crea `setup.sh` no cambia en esta versión.
- **Solo tests: la suite del núcleo ya no depende del registro de la instancia en los correos de
  auth.** `email-links.test.ts` y los tests de `forgot-password`/`verify-email` fijaban las rutas
  internas sin aislar `@/instance/registry`, así que una tienda que remapeara `/reset-password` o
  `/verify-email` con `publicPaths` veía fallar tests del núcleo. Ahora simulan un registro vacío
  (como los tests de sitemap y `llms.txt`) y el ejemplo vivo remapea también `/reset-password`,
  de modo que el job «contrato» detecte en el futuro cualquier test no aislado. Sin cambios de
  comportamiento.
- **Sentry en el navegador es opcional y se carga de forma diferida.** `instrumentation-client.ts`
  ya no importa `@sentry/nextjs` de forma estática: el SDK (~162 kB gz con el chunk de replay
  aparte) solo se pide cuando hay `NEXT_PUBLIC_SENTRY_DSN` y el navegador queda inactivo (o en la
  primera navegación del App Router). **Sin DSN, `next.config.mjs` resuelve `@sentry/nextjs` a un
  no-op y el SDK no viaja en el build.** `SENTRY_DSN` se sigue usando para servidor/edge y, si no
  hay DSN público, se reexpone como `NEXT_PUBLIC_SENTRY_DSN` para no duplicar la variable. Session
  Replay pasa a ser **opt-in** (`NEXT_PUBLIC_SENTRY_REPLAY=true`): antes se registraba siempre. Los
  errores de la ventana previa a la carga se guardan en un buffer y se envían al inicializar.

### Performance
- **El JS inicial de una página de tienda baja ~107 kB gz (−32 %).** Medido con `next build` +
  `next start` sobre el stub de CI (`STUB_GRAPHQL_PORT=18162`), sumando los chunks gz que referencia
  el HTML: `/` pasó de **331,9 kB** a **224,6 kB** sin DSN y a **226,8 kB** con DSN (el SDK real
  queda en un chunk de 162,2 kB que no se descarga hasta la carga diferida). En el build sin DSN no
  queda ninguna referencia al SDK.
- **Los parsers de extensiones del carrito ya no importan zod.** `lib/loyalty/cart.ts` y
  `lib/memberships/cart.ts` validan con guards manuales equivalentes (`lib/validation/light.ts`):
  mismas reglas y mismos tests, sin arrastrar ~34 kB gz al bundle de un componente cliente que los
  importe. En el build de este repositorio zod solo entraba en la página de checkout (validación de
  formularios), no en el bundle compartido; el cambio elimina esa dependencia de los parsers de
  carrito para cualquier instancia que los use en el cajón.

### Fixed
- **El modo oscuro con `design.color_scheme: system` funciona de punta a punta.** `ThemeTokens` publicaba
  los colores claros después de `globals.css`, con la misma especificidad que `.dark`: el lienzo seguía
  claro y `.dark .prose` pintaba texto claro encima. El `background`, `foreground` y `surface` del panel
  pasan a aplicarse solo sin `.dark`. **Cambio observable para quien visita en oscuro; en claro nada
  cambia.** Una tienda sin tema oscuro debe fijar `design.color_scheme: "light"` (`docs/UPGRADE.md` §3.7).
- **La libreta de direcciones identifica por `id`, no por posición.** Con `index`, si la lista cambiaba
  entre leer y guardar (otra pestaña, un borrado), la edición caía sobre otra dirección. `PUT` y `DELETE`
  aceptan `{ id }` (404 si ya no existe) y `{ index }` sigue funcionando. Sin migración de datos: las
  direcciones guardadas reciben un identificador derivado al leerlas y se graba en la siguiente
  escritura. El starter (`AddressManager`) ya usa `id`.
- **Pantallas de último recurso (`app/error.tsx`, `app/not-found.tsx`).** Se pintan cuando el layout de
  `[locale]` falló, sin `globals.css`: salían sin estilos, el error enseñaba `error.message` y el 404
  iba en inglés. Ahora llevan estilos en línea, texto en el idioma por defecto del sitio y, en el
  error, solo la referencia (`digest`) para cruzar con el log.
- **Una fuente del panel que nadie registra ya no tira la fuente cargada.** `ThemeTokens` publicaba
  `--font-sans: "<nombre>", system-ui, sans-serif`: con un nombre sin `@font-face` (la web no importa
  `font_url`, que solo usan los correos) el sitio caía a la fuente del sistema aunque el layout hubiera
  cargado otra con `next/font`. Ahora la reserva es `var(--font-inter, system-ui)`. Con el nombre por
  defecto («Inter») el resultado no cambia. El panel ya explica para qué sirve `font_url`.
- **`getMenu` ya no traga los fallos de WordPress:** deja el evento
  `navigation.menu_read_failed` (`warn`) y sigue devolviendo `null`. Un menú sin asignar o una
  location que el tema no registra no son fallos y no se registran.
- **La landing de producto (`/products/<slug>/learn`) no heredaba la caja SEO de su ficha.** El
  sitemap ya la omitía con la ficha en `noindex` o con canónica ajena, pero la página seguía
  declarando sus `alternates` y siendo indexable. Ahora hereda: ficha `noindex` → landing
  `noindex, follow` sin `alternates`; ficha con canónica manual → también `noindex, follow` (no
  se inventa una canónica propia ni se hereda la de la ficha). Helper
  `inheritedIndexMetadata` en `lib/seo/entity-index.ts`. Sin cambios de contrato.
- **El índice A-Z del catálogo y `llms.txt` ignoraban las exclusiones de la instancia en fichas
  y categorías.** `/products/archive` filtraba las fichas ocultas y las de la caja SEO, pero no
  `InstanceRegistry.sitemap.exclude`: una instancia que excluye fichas o categorías (porque
  redirigen a otra página) las veía enlazadas en el A-Z; `llms.txt` tampoco lo aplicaba a las
  categorías. Ahora sitemap, `llms.txt` y A-Z comparten criterio (caja SEO + `exclude`, exactas o
  con `/*`, contra la ruta interna) mediante `isPathAnnounced` (`lib/seo/announce.ts`), que una
  instancia con vistas propias puede llamar directamente. Sin cambios de contrato.
- **Sitemap vacío y `llms.txt` en 404 hasta una hora tras cada despliegue.** El índice, los
  segmentos y `llms.txt` eran ISR: se prerenderizaban en el build de la imagen, que corre sin
  WordPress, y servían ese resultado degradado hasta revalidar. Ahora son dinámicos (como
  `robots.txt` e `indexnow.txt`); los datos siguen en la Data Cache y el CDN los cachea
  (`s-maxage`). Un test impide volver a ponerles ISR.
- **El precio del JSON-LD de producto salía corrupto** en tiendas con `$` (COP/USD) y en
  productos variables: «&#36;12.000» se declaraba como 3612000 y «$10.00 - $20.00» como
  100020.00. Ahora lo lee `parseMoneyAmount`; un variable con precios distintos es un
  `AggregateOffer` y, sin precio legible, no se declara oferta. Fuera también `speakable` de
  `Product` (schema.org no lo admite ahí) y el ID interno como `sku`.
- **La migración de códigos de recuperación 2FA ya no se ejecuta antes de instalar WordPress.**
  En una instalación nueva, WP-CLI carga los mu-plugins y dispara `init` antes de que existan
  `wp_options`/`wp_usermeta`; `migrateRecoveryCodesV2()` intentaba leer la opción y borrar metas y
  el log de `setup.sh` recogía errores de «tabla inexistente». Ahora sale sin tocar la base si
  `wp_installing()` es verdadero o `is_blog_installed()` es falso, y se ejecuta una sola vez en la
  primera carga con el sitio instalado (sigue siendo idempotente).
- **`HWE_LOGIN_SLUG=` vacío ya no secuestra la raíz `/` en Caddy.** Caddy solo aplica el valor por
  defecto de `{$HWE_LOGIN_SLUG:wp-login.php}` si la variable no existe; con el valor vacío que
  traían las plantillas, el `handle` quedaba en `/` y `https://<dominio>/` respondía 302 a
  `/wp-admin/` en vez de servir la tienda. `docker-compose.prod.yml` pasa ahora a Caddy
  `${HWE_LOGIN_SLUG:-wp-login.php}` (vacío = login en `/wp-login.php`) y WordPress sigue
  recibiendo el valor vacío, que ya trataba como «sin mover». La ruta `/wp-login.php` puede
  aparecer dos veces en el matcher de Caddy cuando el slug cae al valor por defecto; es inocuo.
- **El contenedor `backup` de producción ya arranca y hace copias.** Usaba `alpine:3.23` y
  ejecutaba `apk add mariadb-client jq` en cada arranque, pero solo está en la red interna `data`
  (sin Internet): la instalación fallaba y el contenedor reiniciaba en bucle sin copiar nada. Ahora
  el servicio se construye desde `backend/docker/backup/Dockerfile` con las dependencias
  horneadas (`image: hwe-backup:prod`, `pull_policy: build`), conserva la red `data`, los
  volúmenes, las capacidades y los límites, y el `apk add` del entrypoint queda solo como
  respaldo: si aun así faltan binarios, sale con un error claro en lugar de fallar en silencio.
- **El frontend de desarrollo deriva su origen público de `FRONTEND_PORT`.** Con una pila en otro
  puerto, `NEXT_PUBLIC_SITE_URL`, `ALLOWED_ORIGIN`, `HEADLESS_FRONTEND_URL` y
  `HEADLESS_ALLOWED_ORIGINS` seguían fijando `localhost:3000`: los enlaces de recuperación y
  verificación apuntaban al puerto de otra pila y la barrera de Origin del BFF rechazaba las
  escrituras. Ahora, si no se declaran, `docker-compose.yml` las deriva de `FRONTEND_PORT`
  (`http://localhost:<puerto>`); con el valor por defecto los valores efectivos son los de
  siempre. Solo hay que tocar las cuatro variables si el origen público no es ese.
- **El sitemap no anuncia fichas ocultas y ya no se trunca a 100.** El segmento `catalogo` lista
  ahora el catálogo completo recorriendo el cursor de WooGraphQL (hasta 20 tandas, el mismo tope
  que el índice del blog); antes `getProductUrls()` pedía una única tanda de 100 y una tienda con
  más fichas dejaba el resto fuera. Además omite las fichas con visibilidad de catálogo «oculta»
  (`HIDDEN`), incluida su landing de producto: siguen accesibles por URL y se prerenderizan, pero
  no se anuncian. El presupuesto de prerender no cambia (`getProductUrls()` sin opciones sigue
  haciendo una sola petición de 100).
- **El JSON-LD de producto no emite `image: []` ni `description: ""`.** Una ficha sin foto ni
  descripción declaraba ambas claves vacías, que los buscadores leen como datos presentes y sin
  valor. Ahora se omiten cuando no hay URL de imagen o la descripción queda vacía tras recortar
  espacios; no se inventa una imagen de respaldo. Con foto y descripción la salida es la misma.
- **Una tienda sin datos de contacto ya no publica la identidad del framework.** `social.twitter`,
  `legal.email` y `legal.company` venían con valores por defecto de la plantilla
  (`@headlesswp`, `hello@headlesswp.com` y `HWE-Orbit`): una tienda que no los rellenaba los
  publicaba en `Organization.sameAs`, `contactPoint`/`legalName`, en el `creator` de la tarjeta de
  Twitter y en los datos clave de `llms.txt`. Ahora los tres defaults están vacíos en las dos capas
  (`CONFIG_DEFAULTS` y el esquema del Control Center) y el código ya trataba el vacío. **Si tu
  tienda dependía de esos valores por defecto, rellénalos en Marca (Twitter) y Legal (email y
  razón social).** `brand.name` no cambia.
- **`/icon` y `/apple-icon` vuelven a servir la imagen.** Las dos rutas de metadatos dinámicas de
  Next no tienen extensión y el `matcher` del proxy solo excluía las rutas con punto: next-intl las
  trataba como páginas, así que respondían un 404 en HTML y el favicon (y el icono de iOS) no
  cargaba. El `matcher` las excluye ahora por nombre exacto, sin tocar `/icon-guide` ni `/api/*`
  (la barrera de Origin sigue entrando).
- **Vaciar el carrito responde 200 con el carrito vacío, no 500.** La Store API de WooCommerce
  contesta a `DELETE /cart/items` con una lista vacía, y el BFF la pasaba a
  `completeStoreCart` como si fuera un `StoreCart`: la petición acababa en 500 y el cajón seguía
  enseñando las líneas viejas. Ahora, si la respuesta no tiene forma de carrito, `DELETE
  /api/store/cart` relee el carrito con la misma sesión y el token que haya devuelto el vaciado, y
  responde con ese carrito completado. Si la relectura falla se devuelve el error normalizado; el
  `Cart-Token` se sigue persistiendo en su cookie.
- **El rate-limit de WordPress ya no cuenta las llamadas del BFF como si fueran de un solo
  cliente.** `/wp-json/` (120/min) y `/graphql` (60/min) se limitaban por IP, y el BFF llega por la
  red interna con la IP del contenedor del frontend: todos los compradores compartían un único
  presupuesto y unas decenas de usuarios a la vez dejaban la tienda en 429 (`loyalty.summary_failed`,
  `cart.get.error`, `measurement.purchase.error`). Las peticiones con el secreto interno válido
  (`X-HWE-Internal-Secret` = `HWE_REVALIDATION_SECRET`, la misma comprobación de `hwe-bff-only`, ahora
  en el mu-plugin compartido `hwe-bff-secret.php`) no consumen ese presupuesto; sin cabecera, con un
  secreto incorrecto o sin la constante definida se cuentan como antes, y `wp-login.php` no cambia.
  El abuso a través del BFF lo sigue acotando su propio rate-limit por usuario/IP.
- **El cashback y las comisiones por porcentaje pagan su valor real en la moneda.** `hwe-loyalty`
  convertía un porcentaje de la base (dinero) directamente en unidades, así que el porcentaje
  devuelto dependía de `point_value`: con el `0.01` por defecto, un cashback del 3 % pagaba el
  0,03 % del valor de la compra; con `point_value = 10`, el 30 %. Ahora la conversión es única
  (`HWE_Loyalty_Earnings::toUnits()`): se aplica el porcentaje al valor de la base y se divide por
  `point_value` (`floor(round(importe / point_value, 6))`), que es el mismo contrato que ya usaban
  el canje y la descripción del campo. Un 3 % de 59 900 con `point_value = 10` son 179 unidades,
  no 1 797. Las ganancias en unidades fijas (bono por producto, puntos por evento y primas de
  alta) no cambian. Con `point_value <= 0` (canje desactivado) se conserva 1 unidad = 1 de la
  moneda y se registra una vez. **Cambio de importes para las instancias con `point_value != 1`:**
  no se migra el libro —los abonos ya hechos se quedan— y la corrección se aplica a los pedidos
  procesados a partir de la actualización. Fix compatible (parche).
- **Los planes de membresía ya no generan puntos de fidelización.** `hwe-loyalty` calculaba la
  base de ganancias con todas las líneas del pedido, así que comprar un plan generaba cashback,
  comisiones y bono como cualquier producto. Ahora cada línea decide con el filtro nuevo
  `hwe_loyalty_line_earns` (por defecto `true`; un valor no booleano se registra y cuenta como
  `true`) y `hwe-memberships` devuelve `false` para sus productos y variaciones sin que
  `loyalty` conozca el módulo. El Control Center añade «Los planes generan puntos de
  fidelización» (`memberships.plans_earn_points`, apagado por defecto) para que una instancia
  recupere el comportamiento anterior. El canje no cambia: los puntos siguen pudiendo pagar un
  plan, porque es un medio de pago y no una ganancia. Fix compatible (parche).

### Security

- **`follow-redirects` 1.16.2 y `joi` 18.3.1** (GHSA-mrwp-f3q8-3g9p, GHSA-4528-x5fx-h6hg). Solo se usan en desarrollo, a través de
  `wait-on`: no llegan a la imagen de producción.
- **La pasarela de pruebas `noop` ya no puede cobrar ni marcar pedidos pagados en producción. El despliegue de producción traía `PAYMENT_PROVIDER=noop` por defecto (`docker-compose.prod.yml`, `.env.prod.example`) y `noop` firmaba sus webhooks con el literal público `noop-sandbox-secret`: cualquiera podía enviar un evento «aprobado» a `/api/payments/webhook/noop` y dejar un pedido `processing` con `set_paid: true` sin cobro. Ahora la pasarela de pruebas no existe con `NODE_ENV=production`: el registro no la activa ni atiende su webhook (404) aunque `PAYMENT_PROVIDER` o el panel la indiquen, `noop` ya no usa el literal público fuera de desarrollo/test, el guard de arranque aborta con `PAYMENT_PROVIDER=noop` o con el secreto público, y las plantillas de producción ya no fijan `noop`. Acción del operador: fija una pasarela real en producción (`wompi`, `avalpay`…) y deja `NOOP_INTEGRITY_SECRET` vacío; sin pasarela, el cobro responde 503 (antes caía a `noop`).**
- **El BFF ya no acepta un refresh token como sesión.** WPGraphQL JWT Authentication firma el
  access token y el refresh token con el mismo secreto y el mismo algoritmo (HS256): la firma no
  distingue una credencial de la otra, y el refresh token se reconoce solo por
  `data.user.user_secret` (y vive 365 días). `verifyAuthToken` comprobaba la firma y que existiera
  `data.user.id`, pero no el tipo de credencial, así que un `hwe_rt` filtrado presentado en la
  cookie de acceso montaba sesión en todo el BFF —también en las rutas que consultan WooCommerce con
  las claves de administrador del BFF, que nunca pasan por WordPress— y ni `logout-all` ni el cambio
  de contraseña lo revocaban: ambos solo rotan el secreto por usuario, que WordPress compara
  únicamente cuando valida un bearer (`enforceRefreshTokenSecret`). Ahora el verificador del BFF
  exige la forma de access token y rechaza cualquier JWT que lleve `data.user.user_secret`; el
  refresh token sigue teniendo su único uso legítimo en `/api/auth/refresh` y en el refresco
  transparente de `proxy.ts`, que lo canjean en WordPress. No cambia el contrato para sesiones
  legítimas (login, registro, 2FA y refresco siguen igual) y no requiere acción del operador.
- **Restablecer la contraseña cierra las sesiones anteriores.** El reset
  (`POST /api/auth/reset-password` → `POST hwe/v1/auth/reset-password`) cambiaba la contraseña
  con `reset_password()` y respondía 200 sin tocar `graphql_jwt_auth_secret`, el único mecanismo
  del servidor para invalidar refresh tokens. Como el plugin WPGraphQL JWT Authentication 0.7.2
  emite refresh tokens de hasta 365 días que solo se comparan con ese secreto
  (`enforceRefreshTokenSecret`), un `hwe_rt` copiado antes del reset seguía canjeándose por un
  access token nuevo en `/api/auth/refresh`: el atacante conservaba la cuenta que la víctima creía
  recuperada. Ahora `handleResetPassword()` llama al helper `revokeRefreshTokens()` (el mismo de
  `logout-all`), que rota el secreto del usuario y destruye sus sesiones nativas de WordPress; si
  la rotación falla, el reset responde **500** con `error_log('[hwe] auth: reset-password: …')` en
  vez de dar el cierre por hecho. La misma rotación se engancha a la acción `wp_set_password` del
  núcleo, así que cubre también el reset nativo de `wp-login.php` (que no cruza el BFF). **Cambio de comportamiento:** los refresh tokens emitidos
  antes de un reset dejan de valer (es lo esperado) y `logout-all` responde 500 si no pudo rotar
  el secreto. Sin acción del operador.
- **El presupuesto de fuerza bruta del login de WordPress ya no se puede esquivar añadiendo un marcador de API a la query. `rate-limit.php` clasificaba con `str_contains()` sobre el `REQUEST_URI` completo (query incluida) y evaluaba `/graphql` y `/wp-json/` antes que el login: `POST /wp-login.php?x=/wp-json/` gastaba el cubo REST (120/min) y `POST /wp-login.php?x=/graphql` el de GraphQL (60/min), mientras el cubo de login (5/300 s) quedaba intacto; con `HWE_LOGIN_SLUG` pasaba igual con `POST /<slug>?x=/wp-json/`, y la acción `lostpassword` sufría el mismo escape. Un cliente no autenticado pasaba de 5 intentos cada 5 minutos a unos 120-180 por minuto contra el único login humano de la pila, que además no pasa por el segundo factor del BFF. Ahora la clasificación usa la ruta parseada (`wp_parse_url(..., PHP_URL_PATH)`), el intento de login (POST a `/wp-login.php` o a la ruta de `HWE_LOGIN_SLUG`) se decide primero y gasta solo `HWE_RL_LOGIN` con cualquier query, y REST/GraphQL se reconocen por segmento de ruta y por las formas que WordPress despacha (`?rest_route=`, `?graphql`). Sin variables nuevas ni migración: el login sigue limitado a 5 intentos cada 5 minutos por IP y las exenciones del BFF (secreto interno) y de WP-CLI se mantienen. Nota para operadores: las peticiones REST con `?rest_route=` (enlaces permanentes planos) y `/wp-json` sin barra final ahora sí consumen el presupuesto de 120/min que antes no tocaban; las llamadas del BFF con el secreto interno siguen exentas.**
- **Tope de bytes en los cuerpos del BFF (413).** Cada Route Handler materializaba el cuerpo completo con `request.text()`/`request.json()` antes de decidir nada —incluida la firma de los webhooks—: el rate-limit cuenta peticiones, no bytes, y el único tope era el `request_body max_size 130MB` global de Caddy (pensado para medios), que el catch-all heredaba también para `/api/*`. Un POST anónimo a un webhook podía enviar 130 MB, bufferease en el proceso (~2× los bytes de red: buffer + cadena) y hashearse antes de responder 401; dos concurrentes superaban el límite de 512 MB del contenedor del frontend y tumbaban la tienda entera hasta que Docker la reiniciaba. Ahora `frontend/src/lib/api/body.ts` impone **64 KiB** para los JSON de escritura y **256 KiB** para los webhooks firmados: comprueba el `Content-Length` declarado y cuenta los bytes reales del stream (cuerpos `chunked` sin longitud), cancela la lectura al pasarse y responde **413** sin hashear ni tocar WordPress. `guardMutation` aplica el tope JSON a toda escritura y `lib/security/webhook.ts` sigue verificando sobre los bytes crudos, ya acotados. Caddy añade un bloque `handle /api/*` con `request_body max_size 1MB`, separado de los 130 MB de la medioteca. **Cambio de comportamiento:** un cuerpo de escritura mayor de 64 KiB (o un webhook mayor de 256 KiB) recibe 413; no hay variables nuevas ni migración y ninguna ruta del framework manda cuerpos de ese tamaño.
- **El listado público de productos ya tiene presupuesto por IP sobre todo el GET, no solo sobre `?search=`.** `GET /api/store/products` es anónimo y cada forma de su query string (`category`, `first`, `after`, precios…) acababa en una consulta WPGraphQL distinta: la clave del Data Cache incluye las variables, así que variar la URL producía siempre un fallo de caché, y WordPress exime del suyo a todo el tráfico del BFF (secreto interno), que en producción comparte cinco workers de Apache con el resto de la tienda. El único `rateLimit` vivía dentro de `if (searchQuery)`, de modo que el listado, los filtros y la paginación no tocaban el limitador. Ahora todo el handler consume un presupuesto de 60 peticiones/minuto por IP antes de resolver la config del sitio o llamar a WordPress (429 con `Retry-After` si se supera), `first` se acota en la frontera a 24 (12 por defecto) y `category`, `minPrice`, `maxPrice` y `after` mal formados se descartan antes de construir la consulta. **Cambio de comportamiento:** el listado, los filtros y el scroll infinito comparten ahora ese límite (la UI pide 12 por página, así que el uso normal no lo roza); una integración que pidiera más de 24 productos por página recibirá como máximo 24. No requiere acción del operador.
- **El `image_tag` del CD deja de ser código: se valida antes de cualquier uso.** El workflow `.github/workflows/cd.yml` interpolaba `${{ inputs.image_tag }}` dentro del `run:` que resolvía la etiqueta de imagen y volcaba el resultado con `echo` sin escapar en `$GITHUB_OUTPUT`; después, la referencia derivada se interpolaba en el `script:` remoto de `appleboy/ssh-action`. Como GitHub sustituye las expresiones como texto antes de que bash (o el shell del host) las parsee, una etiqueta maliciosa ejecutaba comandos en el runner —que tiene `packages: write` y el token del checkout— y en el host de despliegue. Ahora la etiqueta entra por `env:`, se valida contra la gramática de Docker (máximo 128 caracteres; primer carácter `[A-Za-z0-9_]`; resto `[A-Za-z0-9_.-]`) mediante `.github/scripts/validate-image-tag.sh`, los outputs se escriben con `printf` y la referencia de imagen se entrega al SSH por `envs`. El gate de «CI en verde» solo se omite cuando el paso anterior ya validó una etiqueta de rollback. Cambio de comportamiento: un `image_tag` que no cumpla la gramática de Docker se rechaza con error antes de construir o desplegar; los tags válidos y el rollback siguen funcionando igual.
- **Los códigos de recuperación de 2FA pasan a 128 bits y a un verificador HMAC con pimienta de
  servidor.** Se generaban con `random_bytes(5)` (40 bits) y se guardaba `hash('sha256', $code)`
  sin sal ni pimienta, así que quien obtuviera una copia de `wp_usermeta` (backup, réplica de
  lectura, volcado SQL o SQLi en otro componente) podía recorrer el espacio offline (~2^36,5
  intentos esperados con 10 códigos) y usar el código recuperado como segundo factor, incluso
  para desactivar el 2FA. Ahora cada código tiene **128 bits** (`random_bytes(16)`, 32 hex
  mostrados en 8 grupos de 4) y solo se guarda un **HMAC-SHA-256** con una pimienta derivada de
  la clave de servidor fuera de la BD (`HWE_2FA_KEY`, con los mismos respaldos que el cifrado del
  secreto TOTP), comparado con `hash_equals` y de un solo uso; sin clave la operación falla
  cerrada (500 al activar, rechazo al verificar, con `error_log('[hwe] auth: …')`). Una migración
  idempotente versionada (`hwe_2fa_recovery_v2_migrated`) borra los códigos del formato antiguo al
  actualizar: **los códigos de recuperación emitidos antes dejan de valer y hay que regenerarlos**;
  el TOTP de la app de autenticación sigue funcionando sin cambios. El contrato del BFF no cambia:
  `recoveryCode` ya admite el nuevo formato de 39 caracteres sin recortarlo.
- **La reseña de un pedido ya no puede publicar reseñas de producto con
  `ecommerce.reviews_enabled` apagado.** El handler `POST /api/store/orders/[id]/review`
  solo comprobaba el módulo `site-reviews` y el `products: true` del cuerpo llegaba
  directamente a `publishProductReviews`, que escribe el lote en
  `/wp-json/wc/v3/products/reviews/batch` con las claves de administración y crea cada
  reseña como aprobada y `verified`. Un comprador con un pedido completado podía, con una
  petición manual mismo-origen (cookie de sesión + token CSRF), saltarse el flag que la
  ruta hermana de reseñas de producto (`/api/store/reviews/*`) y la UI sí respetan y
  publicar opiniones verificadas aunque el administrador tuviera las reseñas de producto
  apagadas, que además aparecían en el JSON-LD de la ficha. Ahora el fan-out a productos
  solo se ejecuta con el flag encendido y `publishProductReviews` vuelve a comprobarlo por
  su cuenta (defensa en profundidad para todos sus llamadores); con el flag apagado la
  reseña del pedido (módulo `site-reviews`, independiente del flag) se sigue guardando y
  la respuesta devuelve `productsReviewed: 0`, y el JSON-LD de producto deja de emitir
  `aggregateRating`/`review`. El flag apagado no cambia el 404 de la ruta: solo impide el
  fan-out. No requiere acción de los operadores.
- **El post destacado de `/blog` deja de estar al alcance de Colaborador y Autor.** La pantalla
  `Entradas → Post Destacado` y su guardado se autorizaban con `edit_posts`, una capacidad que
  ambos roles tienen, y el nonce lo imprimía esa misma pantalla: un Colaborador podía fijar
  cualquier entrada ya publicada como portada del blog (o limpiar la selección) sin poder editar
  el contenido de otros autores. Ahora la pantalla y el handler exigen `edit_others_posts`
  (`HWE_FEATURED_POST_CAP`, filtrable con `hwe_featured_post_capability` para que una instancia
  conceda otra capacidad de forma explícita y sin volver a `edit_posts`), el nonce sigue siendo
  obligatorio y el id se valida al guardar: solo se acepta un post `post` publicado; `0` limpia
  la selección y un id inexistente, de otro tipo o no público no se guarda, se avisa en la
  pantalla y se registra con `[hwe] featured-post: …`. Cambio de comportamiento: Colaborador y
  Autor ya no ven la pantalla ni pueden cambiar el destacado; si tu tienda usaba uno de esos
  roles para curarlo, concede la capacidad con el hook (ver `docs/UPGRADE.md`).

## [2.2.0] — 2026-10-25

Puntos de extensión para instancias y los huecos que aparecieron al instanciar el framework en
Docker. Una instancia puede servir rutas públicas propias (`InstanceRegistry.publicPaths`) y su
zona horaria (`timeZone`), funcionar con un solo idioma, topar el canje de puntos en porcentaje,
correr su pila Docker junto a otra en la misma máquina y pasar el CI del núcleo en su propio
repositorio (`HWE_INSTANCE=true`, también para los e2e de `tests/e2e/instance/`). Además, WP-CLI
corre con las constantes de WordPress, la revalidación llega al frontend dentro de Docker y borrar
un post con `memberships` activo ya no revienta. `HWE_CORE_CONTRACT_VERSION` pasa a `2.2.0`, sin
cambios incompatibles. **Para actualizar una instancia** sigue `docs/UPGRADE.md` §3 (merge del
tag) y la nota §3.2 «v2.1 → v2.2».

### Added
- **Rutas públicas configurables por la instancia (`InstanceRegistry.publicPaths`).** Una
  instancia puede servir las carpetas de `app/[locale]/` con otros tramos públicos (p. ej. en
  español) declarando solo datos en `frontend/src/instance/registry.ts` (`"/products":
  "/productos"`; los hijos heredan el prefijo y una entrada propia manda; el valor puede ser un
  mapa por idioma). Un módulo puro (`lib/instance/public-paths.ts`) traduce en los dos sentidos
  rutas concretas (casa plantillas `[slug]`, conserva `?…`/`#…`) y lo usan `localizedPath`
  (canónicas, `hreflang`, sitemap, JSON-LD, `llms.txt` y enlaces de los correos), la navegación
  (`Link`, `redirect`, `permanentRedirect`, `getPathname`, `useRouter`), `robots.txt` (veta la
  forma pública y la interna), los segmentos reservados de landings, `?return=` (`safeInternalPath`
  acepta las dos formas), los banners y la extracción de enlaces del blog. `proxy.ts` reescribe la
  URL pública a la carpeta interna y responde **308** de la ruta interna antigua a la pública; el
  mapa se valida al arrancar (choques, `api`, idiomas, rutas mal formadas) con un error claro. Sin
  mapa, todas las URL son idénticas a las de `v2.1.0`.
- **Instancia de un solo idioma.** El núcleo deja de suponer que existe un catálogo `en`:
  `i18n/request.ts` deriva los idiomas y los mensajes de `routing.locales` (el tipo `Locale`
  sale de ahí), los catálogos viven en un único módulo (`src/i18n/messages/catalogs.ts`) al que
  cualquier idioma sin catálogo cae a `es`, y `scripts/check-i18n-parity.mjs` compara `es` con
  cada idioma **secundario** de `routing.ts` (con uno solo no compara nada y pasa). Una instancia
  monolingüe edita **solo** `locales` en `frontend/src/i18n/routing.ts` y borra
  `messages/en.json`; `tsconfig.json` (tipos), `next.config.mjs` (build) y `vitest.config.ts`
  (tests) resuelven el catálogo ausente al español. Los tests del núcleo ven siempre los idiomas
  del framework (`tests/stubs/i18n-routing.ts`, aliasado en Vitest) y las pocas aserciones que
  comparan textos en inglés se omiten cuando ese catálogo no existe. Nuevo campo opcional
  `timeZone` del `InstanceRegistry` (cadena IANA o mapa por idioma) para que `i18n/request.ts`
  formatee fechas en la zona de la tienda; sin él, los valores de siempre. El CI gana el job
  «Frontend (un solo idioma)»: copia el repo con `locales: ["es"]` y sin `en.json` y repite
  lint, tipos, formato, paridad, tests con cobertura y build.
- **Tope de canje de puntos en porcentaje (`loyalty`) y filtro `hwe_loyalty_max_redeemable`.**
  El nuevo ajuste público `loyalty.max_redeem_percent` (entero 0–100, `0` = sin tope, acotado al
  sanear) limita el descuento a ese porcentaje de la base **sin envío** (`items_total` +
  `fees_total`, la suma que reparten distinto los tres llamadores de `quote()`), convertido a
  puntos hacia abajo, y se combina con el saldo, `max_redeem_per_order` y `min_cash_due` tomando
  el menor. El filtro estable `hwe_loyalty_max_redeemable` `( int $max, array $context ): int`
  se aplica dentro de `quote()` sobre el máximo ya calculado, con `items_total`,
  `shipping_total`, `fees_total`, `balance` y `settings`: **solo puede endurecer** (un valor
  mayor, negativo o no entero se ignora y se registra; `0` cierra el canje). Como todo pasa por
  `quote()`, rige igual en el carrito, en la extensión `hwe-loyalty` y en la confirmación del
  pedido. `maxRedeemable` del frontend replica el cálculo para la UI.
- **El CI del núcleo funciona dentro del repo de una instancia.** `.github/**` es núcleo y no
  se edita, pero dos jobs solo tenían sentido en el repositorio del framework: `anti-instance`
  persigue justo los tokens del código de la instancia y `contract` superpone
  `examples/instance-minimal/` al repo, pisando su `registry.ts` y sus `mu-plugins/instance/`.
  El interruptor es la variable de repositorio `HWE_INSTANCE`, con el valor exacto `true`
  (cualquier otro valor o su ausencia mantiene el comportamiento del framework): los dos jobs
  llevan `if: ${{ vars.HWE_INSTANCE != 'true' }}`, el job del frontend la recibe como `env`,
  `check-anti-instance.sh` sale con 0 y un mensaje, y `gitignore.test.ts` omite solo los bloques
  que describen la política del framework (carpeta de instancia ignorada y patrón de plugins
  comentado); los de secretos y copias se comprueban siempre.
- **`frontend/tests/e2e/instance/`, la carpeta de E2E de la instancia.** Los specs del núcleo
  (`tests/e2e/*.spec.ts`) están escritos contra las vistas del *starter*, que una instancia
  reescribe por contrato, así que en su repositorio fallarían siempre. La nueva carpeta es suya
  (el framework solo versiona su `README.md`) y `playwright.config.ts` la ignora con `testIgnore`
  en el framework: no se ejecuta en `npm run e2e` ni en su CI aunque se haga merge de él. Con la
  variable de repositorio `HWE_INSTANCE=true`, las dos pasadas del job `e2e` (normal y módulos
  apagados) ejecutan **solo** `tests/e2e/instance/`, con `--pass-with-no-tests` para que el job
  pase mientras la instancia no tenga specs; sin la variable, el job ejecuta la suite completa y
  la pasada de módulos apagados de siempre (fail-closed: solo el literal `true` cambia algo).
  `docs/CREATE_INSTANCE.md` («CI de la instancia») explica además qué puede probar ahí una
  instancia —el stub de GraphQL, no su WordPress— y que los recorridos contra su pila real se
  corren en local con `E2E_BASE_URL`.

### Changed
- **Contrato de instancia `2.2.0`.** `HWE_CORE_CONTRACT_VERSION` sube de `2.1.0` a `2.2.0`
  por el ajuste y el filtro nuevos de `loyalty` y por los campos `publicPaths` y `timeZone` del
  registro. No hay cambios incompatibles: una instancia sin configurar conserva el
  comportamiento y las URL de la `2.1.0`; la nota de actualización está en `docs/UPGRADE.md`
  §3.2. El ejemplo vivo (`examples/instance-minimal/`) declara los dos campos nuevos y su test
  los cubre.
- **Varias pilas Docker en la misma máquina.** Los nombres de contenedor dejan de estar
  escritos a mano: `docker-compose.yml` y `docker-compose.prod.yml` los construyen con
  `HWE_CONTAINER_PREFIX` (por defecto `hwe`, así que sin configurar nada son los de siempre:
  `hwe_db`, `hwe_wordpress`, `hwe_wp_cron`, `hwe_redis`, `hwe_frontend`, `hwe_caddy`,
  `hwe_cache_prune`). En desarrollo, la base de datos y Redis publican `DB_PORT` (defecto
  `3307`) y `REDIS_PORT` (defecto `6379`) en lugar de los literales. `verify-modules.sh` y
  `verify-integration.sh` resuelven sus contenedores por **servicio de Compose del proyecto
  actual** (`docker compose ps -q`, desde la raíz del repo), admiten la anulación explícita
  `HWE_WP_CONTAINER` / `HWE_CLI_CONTAINER` y **abortan** (código 2) si el contenedor resuelto
  pertenece a otro proyecto de Compose, también cuando viene de la variable: ejecutados desde
  el clon de otra instancia ya no pueden activar o desactivar módulos en la pila del framework.
  La resolución vive en `backend/scripts/lib/compose-containers.sh`. `.env.example` documenta
  las variables y que `COMPOSE_PROJECT_NAME` debe ser distinto en cada pila.
- **La puerta anti-instancia conoce el token de una instancia nueva.** El patrón de
  `.github/scripts/check-anti-instance.sh` incorpora el token de la instancia que empieza a
  usar este framework (la única aparición del nombre en el repositorio: el script se excluye a
  sí mismo del escaneo). Un caso de `CheckAntiInstanceTest` lo fija con el token partido en dos
  cadenas, como los demás, para que el test no se cace a sí mismo.

### Fixed
- **Borrar un post con metas ya no revienta con el módulo `memberships` activo.**
  `HWE_Memberships_Levels::forgetMeta()` estaba enganchado a `deleted_post_meta`, que entrega
  una **lista** de ids de meta como primer argumento, pero lo declaraba `int`: cualquier
  `wp_delete_post()` de un post con metas (un elemento de menú, por ejemplo) lanzaba
  `TypeError: … Argument #1 ($metaId) must be of type int, array given`. Ahora acepta un id o
  una lista (como `Access::onProductMetaChanged`), sin cambiar qué olvida: el nivel memoizado
  del post afectado. Un test cubre la forma con lista.
- **La revalidación desde WordPress alcanza al frontend en Docker.** `Revalidation` hacía POST a
  `HEADLESS_FRONTEND_URL/api/revalidate`, que en desarrollo es `http://localhost:3000`: dentro de
  `wordpress`, `wpcli` y `wp-cron` eso es el propio contenedor, así que el cambio no llegaba al
  frontend y, con `blocking => false`, nadie se enteraba. Ahora un solo punto de verdad del núcleo,
  `HWE\ControlCenter\FrontendUrl::internal()` (`mu-plugins/hwe-control-center/FrontendUrl.php`),
  devuelve la URL para llamadas **servidor a servidor**: `HEADLESS_FRONTEND_INTERNAL_URL` si está
  definida y no vacía, si no la pública y, como último recurso, `http://localhost:3000`. La usan
  `Revalidation` y `ConsentStats` (antes duplicaba la lógica) y `setup.sh` para los webhooks de
  WooCommerce. Los enlaces de los correos, CORS y los orígenes permitidos siguen usando la pública.
  El compose (desarrollo y producción) define la interna por defecto como `http://frontend:3000`.
- **`wpcli` y `wp-cron` corren con las mismas constantes que `wordpress`.** `wp-config-docker.php`
  evalúa `WORDPRESS_CONFIG_EXTRA` del entorno del proceso en cada carga, no la hornea en
  `wp-config.php`; los contenedores de WP-CLI leen ese wp-config.php del volumen pero no recibían
  la variable. Por eso cada `wp hwe setup` avisaba de que no había `HWE_REVALIDATION_SECRET` (el
  Control Center no revalidaba y los cambios podían tardar hasta 5 minutos) y WP-CLI corría sin
  `WP_REDIS_*`. El bloque vive ahora una vez en el campo `x-wordpress-config-extra` (ancla YAML)
  y lo usan `wordpress`, `wpcli` y `wp-cron` en desarrollo y producción.
- **Los plugins `hwe-instance-*` llegan a los contenedores en desarrollo.** El compose monta uno
  a uno los módulos del núcleo, así que un plugin de instancia se quedaba fuera y no se podía
  activar con la pila Docker. Se documenta la vía que no toca el núcleo (un
  `docker-compose.override.yml` propio) y se versiona `docker-compose.override.example.yml` con
  el montaje del plugin en `wordpress`, `wpcli` y `wp-cron`, con la misma ruta de destino que los
  módulos y sin montar la carpeta `plugins/` entera (taparía WooCommerce y los plugins de
  terceros del volumen). En producción el compose ya monta `./backend/wp-content` entero.

## [2.1.0] — 2026-10-24

Parches de seguridad de octubre de 2026 (PHP 8.4.27 vía `wordpress:7.1`, Node 24.22.1,
WooCommerce 11.2.1, WPGraphQL 2.25.0, Next.js 16.4.1 y los límites de GraphQL que no se
aplicaban), los módulos `loyalty` y `memberships`, el envío por distancia de `shipping` y la
coexistencia de los tres. `HWE_CORE_CONTRACT_VERSION` pasa a `2.1.0` por los hooks estables
nuevos. **Para actualizar una instancia** sigue `docs/UPGRADE.md` §3 (merge del tag) y, si se creó
sin el historial del framework, §3.1 antes. Después, en el servidor, actualiza las imágenes, los
plugins fijados y el core («Imágenes y plugins de una instancia ya desplegada»): el merge no cambia
lo que ya corre. Una excepción a SemVer, aceptada a propósito: el rediseño de tarifas del módulo
`shipping` es **BREAKING** (ver «Changed») y sale en un *minor*, porque solo afecta a instancias
con `shipping` encendido y tarifas por ciudad ya configuradas, que deben reconfigurarlas.

### Fixed
- **Crear una instancia ya no la deja sin actualizaciones.** `docs/CREATE_INSTANCE.md` mandaba
  clonar `main` y reiniciar el historial (`rm -rf .git && git init`), y `docs/UPGRADE.md` actualiza
  con `git merge` del tag nuevo: sin historia compartida git responde `refusing to merge unrelated
  histories`, así que la instancia no podía recibir parches. Clonar `main` además mezclaba trabajo sin
  publicar con una versión que decía `2.0.0`. Ahora la instancia se clona desde un tag
  (`git clone --branch vX.Y.Z --origin framework`) conservando el historial, y el archivo nuevo
  `FRAMEWORK_VERSION` (raíz, del núcleo) dice de qué release parte. Un test lo ata a la última
  release del CHANGELOG.
- **Reconectar una instancia que se creó sin el historial del framework.** `docs/UPGRADE.md` §3.1
  explica cómo localizar el commit exacto del que se copió (comparando las rutas del núcleo con cada
  commit del framework) y registrarlo como antecesor con `git merge --allow-unrelated-histories -s ours`,
  sin tocar ningún archivo. Usar la release anterior como base no sirve si la copia salió de `main`
  entre releases: en la prueba, partir de `v2.0.0` en vez del commit real dejó 32 conflictos, y el
  commit exacto, ninguno.
- **`docs/COMPATIBILITY.md` vuelve a coincidir con lo que se instala.** Decía zod `4.4.3` y vitest
  `^4.1.11` cuando el paquete fija `4.6.7` y `^4.1.12`. `tests/unit/compatibility-matrix.test.ts`
  compara ahora cada fila con `frontend/package.json` y cada plugin fijado con `setup.sh`.
- **Coexistencia de `loyalty`, `memberships` y `shipping` (auditoría de las 8 combinaciones).**
  Envío gratis de socio: cuando WooCommerce reutiliza el pedido de un intento de checkout que
  falló, la reserva se devuelve si el envío gratis ya no aplica. Solo se gasta la unidad si el
  pedido cobrado lleva de verdad el envío gratis de membresía, y un pedido fallido que nunca se
  cobró puede volver a reservar (antes, un 409 permanente). La petición de envío gratis se olvida
  tras el pedido y al vaciar el carrito. La comisión extra y el regalo de referidos leen el
  referidor confirmado del contrato nuevo `hwe_loyalty_referrer_of()`, y ya no una copia en la
  meta `_hwe_membership_referrer`: esa copia divergía al reasignar, anonimizar o desvincular. La
  migración v3 de `memberships` borra esa meta y Privacidad exporta y borra lo que quede. Al
  desactivar `memberships`, sus productos pasan a borrador; al reactivarlo se restauran (salvo los
  cambiados a mano) y una tarea de WP-Cron concilia los pedidos cobrados durante el apagón. Las
  reversiones de puntos de activación con `loyalty` apagado se encolan y se aplican cuando
  vuelve. Al desactivar `shipping` se retira su zona de reserva, que sin su método dejaba el país
  base sin tarifas. Alternar cualquier módulo revalida `site-config`, `products` y `memberships`,
  que pasan a ser tags del núcleo, y guardar la config de `loyalty` invalida `memberships`. Por
  último, el checkout rechaza con 422 (`zero_total_with_shipping_extras`) los extras de envío en
  cualquier carrito de total 0, no solo en los pagados con puntos. El MANUAL de `memberships`
  describe el apagado seguro: qué no se compensa si se apaga `loyalty` o `memberships` con pedidos
  vivos.
- **Cierres de la revisión final del módulo `memberships`.** `verify-modules.sh` ya no lanza
  `docker compose run` cuando hay un contenedor en marcha: ejecuta WP-CLI con `docker exec` y,
  si no hay ninguno, el respaldo usa el proyecto de la pila y `--no-deps`, así que no puede
  recrear `wordpress` con otro entorno al ejecutarse desde un worktree sin `.env`. Las lecturas
  del estado del socio (`Members::state`, `Grants::forUser`) y de los niveles (`Levels::get`) se
  memoizan por petición y se invalidan en toda escritura (concesiones, privacidad y guardado,
  meta, estado o borrado de niveles), lo que elimina lecturas repetidas del carrito y de
  `purchasable`. La Store API ya no permite sondear el SKU de un producto bloqueado con
  `?search=`/`?sku=` (se reencaminan al nombre, como GraphQL y `wp/v2`), la exportación CSV de
  socios exige `hwe_memberships_manage` y la activación que hace la tarea diaria de una compra
  aplazada ya no reintenta sus puntos (ni duplica `points_skipped` ni deja un rechazo falso).
  README y MANUAL documentan además que un pedido cancelado y reabierto no reactiva la
  concesión, que la comisión extra de referidos no aplica la ventana de `loyalty` y que las
  reseñas de productos bloqueados siguen visibles.
- **Presupuesto de memoria de WordPress (OOM bajo carga).** `memory_limit` valía 512M —el
  límite entero del contenedor— y OPcache reservaba 336 MB (256 de caché + 16 de interned + 64
  de JIT), mientras el dimensionado de Apache (`apache-mpm.conf`) daba por sentados ~90 MB de
  OPcache: un pico de WPGraphQL o el prerender podían consumir el cgroup y matar el contenedor
  (`OOMKilled`), dejando el sitio en 500 hasta que Docker lo reiniciaba. Ahora `memory_limit` es
  256M (techo por petición, lo que recomienda WooCommerce), Apache pasa a 5 workers, OPcache
  baja a 96 + 8 MB con el JIT apagado (WordPress es I/O-bound) y el contenedor `wordpress` de
  producción pasa de 512 a 768 MB. El presupuesto (típico 414 MB; peor caso, una petición al
  tope y 4 workers normales, 610 MB) está documentado en `docs/RUNBOOK.md` §5.
  `tests/unit/apache-mpm.test.ts` lee también `opcache.ini`, `uploads.ini` y el límite del
  compose, y comprueba los dos casos: subir uno sin recalcular los demás ahora falla.
- **Sondas de salud que miden lo que dicen medir.** El healthcheck del frontend (dev y prod)
  llamaba a `/api/health`, que devuelve 200 aunque Redis y WordPress estén caídos y que hace dos
  pings de red cada 30 s: ahora usa `/api/health/live` (liveness puro) y la readiness estricta
  (`?ready=1`) sigue en el gate del despliegue. El de WordPress en producción pedía `/wp-json/`
  (>1 MB con WooCommerce y arranque PHP completo cada 30 s) y pasa al endpoint ligero que ya
  usaba desarrollo (`/wp-json/wp/v2/categories?per_page=1`). Caddy estrena sonda propia contra
  su API de administración (loopback).
- **Segmentación de red y ciclo de vida en producción.** La pila compartía una única red plana:
  Caddy podía resolver y alcanzar `db:3306` y `redis:6379`, y cualquier contenedor comprometido
  llegaba a la base de datos y al Redis de revocaciones, rate-limit e idempotencia. Ahora hay tres
  capas (`edge`, `app`, `data`), `data` es **interna** y Caddy no está en ella; WordPress, el
  frontend y wp-cli/wp-cron conservan salida a Internet por `app` (pasarelas, webhooks, SMTP,
  descargas de `setup.sh`). Además: `init: true` y `stop_grace_period` (adiós al SIGKILL con
  peticiones en vuelo), `cpus`/`pids` acotados, Caddy con 256 MB y `GOMEMLIMIT`, `db` con
  `start_period` (el primer `up` ya no falla), y arranque por `service_started` en vez de
  `service_healthy` para que un WordPress lento no impida servir el sitio cacheado.
- **MariaDB, Redis y el cron, con parámetros coherentes.** MariaDB pasa a 50 conexiones
  (`max-connections`) con `max-allowed-packet=64M` (el default de 16 MB rompía un restore con
  filas grandes), `slow-query-log` con `long-query-time=1` (sin él no se ve la consulta que tumba
  el sitio) y `skip-name-resolve`. Redis deja de bloquear escrituras si falla el `bgsave`
  (`stop-writes-on-bgsave-error no`: aquí los datos son caché y estado reconstruible). El bucle de
  `wp-cron` toma un `flock` (una corrida larga ya no se solapa con la siguiente y duplica acciones),
  se acota con `timeout 300` y atiende SIGTERM. Desarrollo estrena la misma rotación de logs que
  producción.
- **La caché de Next sobrevive al despliegue y las imágenes se purgan.** Solo se persistía
  `/app/.next/cache/images`, así que cada `up -d` dejaba el ISR en frío y todo el sitio se
  regeneraba contra WordPress a la vez. Ahora el volumen `next_cache` cubre todo
  `/app/.next/cache` (ISR, fetch-cache e imágenes) y un servicio `cache-prune` borra a diario las
  variantes de imagen sin uso en `CACHE_IMAGES_MAX_AGE_DAYS` (30) días, que `next/image` no
  recolecta nunca. `warm-cache.sh` calienta con 3 peticiones en paralelo (contra los 5 workers de
  WordPress) en vez de una cada segundo, y sigue admitiendo `WARM_CONCURRENCY=1`.

### Security
- **Desarrollo deja de exponer la pila a la red local.** MariaDB (`3307`), Redis (`6379`),
  WordPress (`8080`) y el frontend (`3000`) se publicaban en `0.0.0.0` con las credenciales por
  defecto y Redis sin auth: en una red compartida cualquiera podía entrar a la base de datos o
  hacer `FLUSHALL` del Redis que guarda la blocklist de revocación, el rate-limit y la
  idempotencia del checkout. Ahora los cuatro se publican solo en `127.0.0.1`; el modo híbrido
  (WordPress nativo contra `127.0.0.1:3307` y `npm run dev`) sigue igual. Para probar desde el
  móvil hay que publicar a propósito con un override.
- **`frontend/.dockerignore` excluye todos los `.env*`.** Antes solo excluía `.env` y `.env.local`
  exactos: un `.env.production` —lo natural al preparar un despliegue— entraba en el contexto y se
  horneaba en la imagen, con Next inlinando en `next build` cualquier `NEXT_PUBLIC_*` y dejando el
  resto en las capas del builder. Ahora el patrón es `.env*` con `!.env.example`.
- **Caddy deja de anunciar el stack y acota la superficie pública.** Se borran `Server` y
  `X-Powered-By` del upstream (Apache ya no emite la versión de PHP: `expose_php = Off`,
  `ServerTokens Prod`, `ServerSignature Off`), se limita el cuerpo de la petición a 130 MB (los
  medios necesitan 128), se añaden timeouts de servidor contra conexiones a goteo (slowloris) y un
  `handle_errors` propio sin caché en vez de la página de error de Caddy. Un `.php` dentro de
  `wp-content/uploads` responde **404** en vez de ejecutarse en Apache. Y el año de `Cache-Control`
  queda solo para `uploads/` (inmutable): el resto de `/wp-content` (CSS/JS de temas y plugins)
  pasa a una hora con revalidación, para que un asset actualizado no quede obsoleto un año en los
  navegadores.
- **El core de WordPress ya no queda congelado en el volumen.** El core vive en
  `wordpress_core:/var/www/html` y el entrypoint de la imagen oficial solo lo copia si falta
  `/var/www/html/index.php`: subir la etiqueta (`wordpress:7.1` → `7.2`) **no actualizaba nada**,
  así que los parches de seguridad del core no llegaban por la vía que se creía. Se añade
  `backend/scripts/update-core.sh` (estado + `verify-checksums`, y `--apply <versión>` para
  actualizar), documentado en `docs/RUNBOOK.md` §10 y `docs/UPGRADE.md`, con el reinicio que exige
  `opcache.validate_timestamps=0`. La actualización sigue siendo un paso explícito de operación
  (no automática) para no cambiar de versión de core en un `up -d`.
- **Los límites de GraphQL no se aplicaban.** `graphql-protection.php` enganchaba
  `graphql_query_max_depth` y `graphql_query_complexity`, filtros que WPGraphQL no tiene: `/graphql`
  aceptaba consultas de cualquier profundidad y complejidad (DoS). Ahora el límite de profundidad va
  por `graphql_query_depth_max` (WPGraphQL ≥ 2.24) y el de complejidad sustituye la regla
  `QueryComplexity` de webonyx, que viene desactivada, por `graphql_validation_rules`. Los valores
  siguen siendo 15 y 1000 (`GRAPHQL_MAX_DEPTH` y `GRAPHQL_QUERY_COMPLEXITY_LIMIT` en `wp-config.php`);
  las consultas del frontend del framework caben con margen, pero una instancia con consultas
  propias más profundas debe comprobarlas o subir el límite. El log de consultas rechazadas
  (`[hwe] graphql: …`) tampoco escribía nada por HTTP, porque WPGraphQL le pasa un `ExecutionResult`
  y no un array: ahora registra también los rechazos de la guardia de `external-integration`.
- **Parches de seguridad del 21 de octubre de 2026 (PHP y Node.js).** La imagen de WordPress pasa
  de `wordpress:7.0-php8.4-apache` a `wordpress:7.1-php8.4-apache` (dev y prod): la etiqueta 7.0 ya
  no se reconstruye y se había quedado en PHP 8.4.23, vulnerable a CVE-2026-109618 y CVE-2026-109619
  («PHP2Shell», RCE sin autenticar, explotada activamente); la 7.1 trae PHP 8.4.27. Las imágenes
  `node:24-alpine` ya traen Node 24.22.1 (CVE-2026-111497, RCE en el descompresor Brotli, y nueve
  más); el build del CD pasa a `pull: true` para que la caché de GHA no cuele una base vieja. Tras
  actualizar, `docker compose pull` y `docker compose build --pull frontend` (ver `docs/UPGRADE.md`).
- **WooCommerce 11.2.1 y WPGraphQL 2.25.0.** `setup.sh` fijaba WooCommerce 10.9.4 (SQL injection,
  corregida en 11.0, y CVE-2026-106608, escalada de privilegios de *shop manager* a administrador,
  corregida en 11.2.0) y WPGraphQL 2.23.1 (CVE-2026-109703, lectura sin autenticar de datos
  embebidos, y los GHSA de 2.24.1: SSRF por IPv6, lectura de contenido en la papelera y
  comprobaciones de capacidad en mutaciones). WooGraphQL 1.0.3 se validó contra WooCommerce 11.2.1.
- **Vitest 4.1.12.** `vitest` y `@vitest/coverage-v8` (desarrollo) corrigen GHSA-qxg6-89mg-rqv8 y
  GHSA-xp26-3454-mjgp (`@vitest/mocker`).
- **Vite 8.3.5.** `vite` (dependencia de desarrollo, vía `vitest` y `@vitejs/plugin-react`) pasa de
  8.0.16 a 8.3.5, que corrige GHSA-587h-7wmj-h5pm, GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw,
  GHSA-9jrq-w75r-8gcw y GHSA-rq7h-c2jc-7f22 (`launch-editor` y `server.fs.allow`). No llega a
  producción (`npm audit --omit=dev` ya estaba limpio), pero `npm run audit:gate` vuelve a pasar.
- **Next.js 16.4.1.** Se sube `next` y `eslint-config-next` de 16.4.0 a 16.4.1, que corrige dos RCE
  críticas (ejecución de código en `use cache` con *typed arrays* y en el optimizador de imágenes
  con SVG) y un DoS en Server Actions. `sharp` queda en 0.35.5 en el lock. El parche de cabeceras
  ISR de `scripts/patch-next-isr-headers.mjs` se revalidó contra esta versión (el bucle de Next es
  idéntico): su `SUPPORTED_NEXT` pasa a `16.4.1`.
- **Pagos solo por WhatsApp sin webhook de pruebas abierto.** Con «Activar pago en línea» apagado,
  el panel oculta la pasarela pero el `noop` por defecto seguía guardado y contaba como activo: su
  webhook (firmado con un secreto público) se atendía y permitía marcar pagado —o cancelar— un
  pedido sin pagar. Ahora, sin pago en línea no hay pasarela activa (`lib/payments/registry.ts`):
  el webhook de `noop` responde 404 y el cobro, 503. Los webhooks de pasarelas reales se siguen
  atendiendo (cobros ya iniciados). El panel explica cómo dejar WhatsApp como único medio.

### Changed
- **(BREAKING) Módulo `shipping`: modelo de tarifas por ciudad rediseñado, sin migración.** Cada ciudad
  tiene un único tipo, *fija* o *por distancia*, y sus importes pasan a **opciones de entrega** repetibles
  (id estable, nombre y casilla de envío gratis por opción). La tarifa la produce un método de envío propio
  de WooCommerce (`hwe_city_rate`) en la zona de reserva, en lugar del filtro `applyCityRate` y del
  `flat_rate` que se sustituía. `shipping.reserve_enabled` pasa a significar «enviar también a las ciudades
  sin configurar». Las ciudades del modelo anterior no producen tarifa hasta reconfigurarlas: wp-admin lo
  avisa con la lista. El checkout sin tarifa responde **409** `{ error, status }` (antes **422**) antes de
  crear el pedido; el frontend debe leer el `status` de `extensions.hwe_shipping`. Versión del plugin 2.0.0.
- **Imagen de producción del frontend: trazabilidad y paridad de runtime.** El stage `prod` lleva
  etiquetas OCI (`source`/`revision` opcionales por build-arg), instala `libc6-compat` como el
  stage base (sharp es nativo) y aplica los parches de Alpine del momento del build con
  `apk upgrade` —el `pull` del tag de Node no los trae—. `public/` se copia con `--chown`, así que
  no queda de root. `docs/GO-LIVE.md` documenta además el endurecimiento que queda pendiente
  (capabilities de WordPress/MariaDB, `read_only` en frontend/Caddy, `wp-content` fuera del
  checkout), los permisos de `.env.prod`, la actualización del core y el cifrado/verificación de
  las copias.
- **Imágenes con el minor fijado.** `node:24-alpine` y `redis:8-alpine` eran *majors*
  flotantes: dos builds del mismo commit podían usar Node o Redis distintos y una regresión de
  runtime entraba en producción sin pasar por CI. Ahora son `node:24.22-alpine` y
  `redis:8.10-alpine` (MariaDB, Caddy y WordPress ya fijaban minor), y el compose de producción
  declara `pull_policy: if_not_present` para que un `up -d` no cambie la base a mitad de un
  despliegue. `docs/COMPATIBILITY.md` documenta la política y cómo fijar por digest si se quiere
  reproducibilidad total.
- **CI: menos minutos de runner y permisos mínimos.** El job `frontend` ejecutaba la suite dos
  veces (`npm run test` y `npm run test:coverage`, que ya corre los tests): ahora solo la segunda,
  con umbrales incluidos. Los navegadores de Playwright se cachean entre ejecuciones del job `e2e`
  (cientos de MB por PR) y el workflow declara `permissions: contents: read` con
  `timeout-minutes` por job, para que un cuelgue no consuma horas de runner y el `GITHUB_TOKEN`
  no nazca con escritura.
- **La suite PHPUnit es ~4× más rápida.** `composer test` cachea en disco lo que Patchwork reescribe
  y los opcodes de PHP (`opcache.file_cache`), en `backend/.phpunit.cache/` (ignorado por git): los
  809 tests que corren con `#[RunTestsInSeparateProcesses]` dejan de recompilar lo mismo en cada
  proceso. Medido en la misma máquina: de 309 s a 75 s en frío y 72 s en caliente (83/80 s con la
  máquina cargada), con los mismos 1.233 tests y 5.660 aserciones. El comando no cambia y las cachés
  se invalidan solas cuando cambia el fuente o `patchwork.json`; se pueden borrar en cualquier momento.
- **La cobertura incluye `hwe-loyalty`.** Faltaba en `<source>` de `phpunit.xml.dist` (solo estaban
  9 de los módulos), así que cualquier informe con `--coverage-*` omitía en silencio el módulo
  con más código (265 tests en 16 clases).
- **`brand.url` tiene predeterminado.** Vacío en el Control Center, el frontend usa su URL pública
  (`NEXT_PUBLIC_SITE_URL`) y lo registra (`site_config.brand_url_default`): las canónicas, el
  JSON-LD, el sitemap y el enlace de referido ya no salen relativos en una instancia sin configurar.
- **Control Center: sedes, pagos y GEO más claros.** Las sedes de Legal son opcionales y pasan de
  4 a 5 (`legal.locations.location_5`, nuevo en `SiteConfig` y `CONFIG_DEFAULTS`): el panel solo
  enseña las que tienen datos, con «Añadir sede» y «Quitar sede». En Pasarelas de pago solo se ven
  las credenciales de la pasarela activa, y ni la pasarela ni sus credenciales si «Activar pago en
  línea» está apagado. La pestaña «SEO & GEO» pasa a «SEO» y las señales de entidad
  (`organization_logo`, `founding_date`, `knows_about`, `alternate_names`, `founder_*`) se editan
  en «GEO (IA)»; sus rutas siguen en `seo.*`, así que la API y el frontend no cambian. El esquema
  gana dos atributos solo de panel: `panel` (pintar un campo en otra pestaña) y `slots` (huecos
  opcionales).
- **Rebrand «HWE Orbit» y nueva paleta por defecto.** El framework pasa a presentarse como **HWE
  Orbit** (HWE = Headless Web Ecosystem) en el README, las cabeceras de plugins y las descripciones
  de los paquetes, y el tema mínimo describe la nueva identidad. La paleta por defecto del Control
  Center, los tokens de `globals.css`, los ejemplos de configuración y el panel pasan a tinta,
  cadmio y ultramar (`brand` `#111111`, `brand_dark` `#000000`, `brand_light` `#3a3a3a`,
  `secondary` `#2a3fd6`, `secondary_dark` `#1f2fa3`, `accent` `#f2c200`, `surface` `#e9e9e6`);
  los colores semánticos de estado no cambian. El nombre por defecto del sitio pasa a
  «HWE-Orbit» (`WP_TITLE`, `brand.name` y la razón social de ejemplo), en lugar de
  «Headless Web Ecosystem» y «HeadlessWP».
- **Lema y tema.** El lema por defecto pasa a «Framework de e-commerce headless» («Headless
  e-commerce framework» en inglés) en lugar de presentar el producto como plantilla, y el tema
  `hwe-headless-base` se muestra como «HWE Orbit» con una descripción nueva (la carpeta y el slug
  no cambian).
- **Autoría:** el autor de los plugins y mu-plugins pasa a «Sergio Jauregui» (cabecera `Author:`),
  el del tema `hwe-headless-base` a «sergioja.com», y el titular en `LICENSE`, `EULA.md`,
  `package.json` y `composer.json` a «Sergio Jauregui».

### Added
- **Envío por distancia en el módulo `shipping`.** Ciudades por distancia con dirección de referencia (con
  «Validar»), radio de cobertura y precio por km con mínimo y máximo, calculado en WooCommerce con
  `Pricing` (una sola implementación). Proveedores intercambiables: Google (Routes y Geocoding v4),
  OpenRouteService y línea recta con Nominatim, que es además el respaldo automático y se marca como tal.
  Caché de distancias y geocodificaciones en transients; backoff de Nominatim. El pin del cliente llega
  por la Store API (`hwe_shipping`), se guarda en la sesión ligado a la calle y WordPress lo valida; sin
  pin no hay tarifa (`needs_location`). Estado del envío en `cart.extensions.hwe_shipping`, `rate_ids` del
  envío gratis, metas de tarifa (al cliente solo las del contrato; las de operación, con `_`, solo en la
  ficha del pedido de wp-admin) y avisos de wp-admin.
- **Integración genérica de mapas en Control Center → Integraciones.** `maps_provider` (`none`,
  `google_maps`, `openrouteservice`) y `maps_api_key` (cifrada). Solo la usa WordPress; no sale por la
  configuración pública ni por el BFF.
- **BFF del mapa del checkout.** `PUT /api/store/shipping/destination` acepta `address_1` y `location`
  (con validación de coordenadas: 422 antes de llegar a WordPress; `location` ausente conserva el punto de
  entrega del carrito y `location: null` lo borra). Nuevas rutas `POST
  /api/shipping/geocode` y `POST /api/shipping/reverse-geocode`, con `requireModule`, `guardMutation` y
  límite propio de 10 por minuto. La libreta de direcciones guarda la ubicación y la borra si cambia la
  calle o la ciudad.
- **Filtros estables del módulo:** `hwe_shipping_distance_providers` y `hwe_shipping_rate_cost`, además
  del filtro núcleo `hwe_control_center_public_config`, con el que el módulo publica `shipping.distance_enabled`.
- **Módulo `memberships` (membresías).** Niveles y beneficios editables (ventaja informativa,
  acceso anticipado, descuento de socio, envíos gratis por periodo, puntos al activar, comisión
  extra y regalo por referido), concesiones transaccionales con línea de tiempo, renovaciones,
  mejoras, congelación, caducidad, revocación y operaciones en masa reanudables. Catálogo exclusivo
  con ficha de escaparate en GraphQL, Store API y WC REST; compra ligada al cobro del pedido;
  descuento de miembro en el carrito y el pedido; carné digital con QR y verificación pública. El
  BFF expone `/api/memberships/{levels,me,history,prices,products/[slug],card,verify/[token]}` y
  `/api/store/cart/free-delivery`, la extensión `extensions.hwe-memberships` y el checkout
  traduce sus conflictos a **409** con `reason`. Ajustes públicos en `config.memberships`, grupo
  reservado en el Control Center, hooks estables `hwe_membership_*`/`hwe_memberships_*`, tipos de
  beneficio ampliables por instancia, tablas `hwe_memberships_*`, capacidades
  `hwe_memberships_{view,manage}` y cobertura en CI (stub con el campo de catálogo y pasada e2e
  sin módulos) y `verify-modules.sh`.
- **Contratos nuevos de `loyalty` y `shipping`.** `loyalty` publica `hwe_loyalty_available`,
  `hwe_loyalty_credit` y `hwe_loyalty_reverse_credit` para que otro módulo abone y revierta puntos
  sin conocer sus clases; `shipping` publica el filtro `hwe_shipping_free_reason` y la constante
  `HWE_SHIPPING_FREE_REASON_FILTER` para que un módulo pida el envío gratis con su propia regla.
  Membresías es el primer consumidor de ambos y no toca clases internas.
- **Módulo `loyalty` (fidelización).** Monedero de puntos y referidos de dos niveles, sin UI: el
  plugin `hwe-loyalty` es la fuente de verdad (libro mayor transaccional con consumo FIFO y
  caducidad, ganancias por pedido y por eventos, canje en la Store API con fee negativo y
  confirmación contra el libro, transferencias atómicas, administración en wp-admin y
  privacidad). El BFF expone `/api/loyalty/{summary,transactions,referrals,referral-link,
  validate-code,transfer}` y `/api/store/cart/points`, con `paid_with_points` en el checkout y la
  cookie `hwe_ref` para el registro. Ajustes en el Control Center → Fidelización (grupo reservado
  `loyalty`), hooks estables `hwe_loyalty_*` y cobertura en CI: stub con el módulo encendido,
  pasada e2e sin módulos y `verify-modules.sh`.
- **Marca de HWE Orbit en el panel** (mu-plugin `hwe-admin-branding`). Esquema de color «HWE Orbit»
  (tinta, cadmio y ultramar), compilado con el `_admin.scss` del core y aplicado por defecto a quien
  tenga el esquema de WordPress (`fresh`), más un login con el símbolo de Orbit. El tema
  `hwe-headless-base` estrena su `screenshot.png`. Una instancia lo apaga con el filtro
  `hwe_admin_branding`.

## [2.0.0] — 2026-10-14

Salto mayor con cambios incompatibles. **Antes de actualizar una instancia de v1, sigue la
guía de [`docs/UPGRADE.md`](docs/UPGRADE.md) §5** (qué cambia, por qué y pasos, por cada cambio
incompatible); el registro completo está en §6.

### Added
- **Contrato de instancia.** El código de una instancia vive en rutas que el framework nunca toca
  (`backend/wp-content/mu-plugins/instance/`, plugins `hwe-instance-*` y `frontend/src/instance/`).
  Hooks estables (`hwe_control_center_schema`, `hwe_control_center_field_types`,
  `hwe_control_center_saved`, `hwe_revalidation_tags`, `hwe_geo_packs`…), `InstanceRegistry` solo
  de datos, grupo `instance` del Control Center, `HWE_CORE_CONTRACT_VERSION`, regla de ESLint de
  frontera y **puerta anti-instancia** en CI. Ejemplo vivo en `examples/instance-minimal/`, que el
  job «contrato» superpone al repo.
- **Nueve módulos opcionales** (`banners`, `shipping`, `product-landing`, `landings`,
  `consent-log`, `site-reviews`, `coupon-rules`, `customer-identity`, `external-integration`):
  plugins `hwe-<id>` con `README.md` y `MANUAL.md`, que se encienden con `modules` en
  `instance.config.json`. Apagados, su lector devuelve vacío, sus rutas del BFF responden 404
  (`requireModule`) y su UI no se pinta.
- **Contenido a N idiomas** (`hwe-content-i18n`): traducción de entradas, productos y términos,
  slug por idioma con 308 a la URL canónica, `translation(locale)` en GraphQL e `i18n.locales` en
  el Control Center.
- **Paquetes por país** (`hwe-geo`: `CO` y `generic`): división, ciudades, tipos de documento y
  prefijo telefónico; el checkout y la libreta de direcciones validan contra el paquete.
- **Mecanismos declarativos:** campos de producto (`hwe_product_fields`) y detalles de línea de
  pedido (`hwe_order_item_details`).
- **HWE Control Center:** tipos de campo extensibles, campos traducibles, pasarelas y credenciales
  por canal interno, backups programables desde el panel (con «Backup ahora» y descarga),
  exportación/importación de la configuración, SMTP y registro de errores.
- **Pagos:** Wompi y Aval Pay de punta a punta (firma, importe y moneda verificados en el webhook),
  medios de pago configurables (en línea, WhatsApp, efectivo) y compra de invitado con cookie de
  pedido (`hwe_guest_order`).
- **Cuenta y tienda:** reseñas de producto solo de compradores, reglas de cupón y «Cupones
  disponibles», identidad del cliente (documento y términos), envío por ciudad con extras y envío
  gratis por regla, landings editoriales y de producto, y blog con categorías, archivo y scroll
  infinito.
- **SEO y GEO completos:** metadatos y JSON-LD por vista, sitemap segmentado, `robots.txt` y
  `llms.txt` por idioma, y `noindex` en las vistas privadas.
- **Analítica y consentimiento:** GA4, GTM, Plausible, Meta (con Conversions API desde el servidor),
  TikTok y HubSpot desde `config.integrations`, con opt-in; registro del consentimiento como
  prueba (módulo `consent-log`).
- **Operación:** servicio `wp-cron`, Caddy sirve los medios, `warm-cache.sh`, CD con la CI en verde y
  copia previa de la base de datos, y **verificación en vivo** (`verify-security.sh`,
  `verify-modules.sh`, `verify-integration.sh`).
- **Tooling:** PHPUnit + Brain Monkey (`composer test`), tests de frontend colocados con `jsdom`,
  `npm run i18n:check`, `npm run audit:gate`, stub de WordPress para CI y e2e (smoke, axe, módulos y
  una segunda pasada sin módulos), umbrales de cobertura de trinquete y reglas de accesibilidad.
- **Documentación:** `docs/UPGRADE.md` (guía v1 → v2), y revisión de `CONFIGURATION`, `SECURITY`,
  `RUNBOOK`, `COMPATIBILITY`, `CREATE_INSTANCE`, `FRONTEND_CONNECT`, `FRONTEND_BUILD`,
  `PLUGIN_DEVELOPMENT`, `README.md`, `AGENTS.md` y `CLAUDE.md`.

### Changed
- **(BREAKING)** Código de instancia → `mu-plugins/instance/` y `src/instance/`; las acciones con
  nombre de instancia pasan a `hwe_control_center_saved`.
- **(BREAKING)** GraphQL: los campos `*En` desaparecen en favor de `translation(locale)`;
  `hweSlugFromEn` pasa a `hweSlugFrom(postType, locale, slug)`; `pickLocalized` recibe la
  entidad y el campo.
- **(BREAKING)** `formatPrice` y `formatStoreAmount` exigen moneda y locale; no hay moneda fijada en
  el código.
- **(BREAKING)** WordPress solo atiende al BFF: GraphQL, Store API y `hwe/v1/auth|consent` responden
  404 sin `X-HWE-Internal-Secret`. Se elimina `NEXT_PUBLIC_WORDPRESS_API_URL`.
- **(BREAKING)** Funcionalidad que pasa a módulo (identidad del cliente, envío, acceso de un
  integrador, landings…); `banners` adopta el modelo tipo × locación y `mandala_presets` pasa a
  `decor_presets`; los campos de producto pasan a `Product.hweFields(locale)`.
- **(BREAKING)** Despliegue: `CSRF_SECRET`, `HWE_SECRETS_KEY` y `HWE_2FA_KEY` obligatorias y sin
  clave de reserva; `ALLOWED_ORIGIN` exacta; el `Dockerfile` del frontend exige el build-arg
  `WORDPRESS_PUBLIC_URL`; la base de datos de producción es un volumen externo (`HWE_DB_VOLUME`).
- Dependencias: Next 16.4.0 (versión exacta, con parche de cabeceras ISR), React 19.3.0, WPGraphQL
  2.17.0 y el resto de la matriz de `docs/COMPATIBILITY.md`.
- Las vistas y componentes heredados pasan a ser un starter neutro (clases de marca, textos en
  `es.json` y `en.json`, cada funcionalidad gateada por su flag o módulo).
- `banners.enabled` es el único campo del grupo `banners` del Control Center; la autoría vive en el
  plugin.

### Removed
- `NEXT_PUBLIC_WORDPRESS_API_URL` y la rama de navegador del cliente GraphQL.
- Los mu-plugins de traducción de v1 (`hwe-content-translation`, `hwe-slug-translation`,
  `hwe-category-translation`, `hwe-tag-translation`, `hwe-blog-category-translation`; eran de
  instancias derivadas, el núcleo v1 no los incluía), sustituidos por `hwe-content-i18n`.
- `woocommerce-email-branding.php` (lo sustituye `hwe-email-chrome` con las plantillas del tema
  base), el parser de banners del núcleo (`lib/config/banners.ts`), `app/sitemap.ts`,
  `BackupConfig::triggerNow()` y la carga del QR de 2FA desde un tercero.

### Security
- Login con 2FA sin tokens antes del segundo factor (id opaco de un solo uso en Redis; sin Redis,
  falla cerrado), alta de 2FA con el secreto en el servidor y QR propio, y activar o desactivar
  exige prueba de posesión (TOTP o código de recuperación).
- `logout-all` y el cambio de contraseña revocan de verdad los refresh tokens; los clientes pueden
  cambiar su contraseña.
- Sin claves de cifrado de reserva (secretos del Control Center y TOTP); `CSRF_SECRET` sin reserva;
  guard de arranque ampliado.
- Origin/CSRF con lista cerrada de rutas firmadas; HMAC único con anti-replay; `returnUrl` y
  `?return=` solo del propio sitio; idempotencia sin fallo abierto; rate-limit en lecturas y
  `wp-login.php`.
- Reseñas con la identidad del perfil, validación con Zod, saneado de HTML con `rel` seguro y tokens
  de diseño validados por tipo; SVG subidos saneados.
- `GET /api/store/products?include=` ya no expone productos sin publicar; la introspección de
  GraphQL falla cerrada; `WP_ADMIN_PASSWORD` obligatoria al instalar.
- Backups reales (antes las copias automáticas de producción no funcionaban), contraseña de MySQL
  fuera de la línea de comandos, `setup.sh` verifica el SHA-256 de lo que descarga y
  `wp cache flush` ya no borra el Redis del frontend.

### Fixed
- **Pagos:** Wompi concilia la transacción con su API antes de aplicar un evento (la `reference`
  no va firmada por Wompi); el pago en línea nunca cae a efectivo ni a WhatsApp si Woo no ofrece
  un medio de cobro (422); el `metadata` del cobro ya no lleva el id bajo `order_key`.
- **Catálogo:** el listado de la tienda (búsqueda, filtros y orden) usa los tipos de WooGraphQL ≥ 1.0
  (`StockStatusEnum`, `ProductsOrderByEnum`, precios `Float`); con el WooGraphQL fijado respondía
  «Unknown type» y la tienda no cargaba. Ordenar por nombre usa `NAME` (el enum no tiene `TITLE`).
- **Catálogo/i18n:** un producto inexistente es `null` y no un error de GraphQL (WooGraphQL lanza
  un `UserError`), con lo que `/products/<slug-de-otro-idioma>` llega al 308 y un slug desconocido
  da 404; la ruta de categorías se hornea (ISR) y devuelve 404/308 reales; el idioma por defecto
  se compara normalizado en `translation.ts`.
- **Control Center:** una lista en un campo de texto (`i18n.locales: ["en", "fr"]`) se une con
  comas en vez de guardarse como «Array».
- **Seguridad:** todos los endpoints de escritura de `api/auth` limitan con `strict: true`
  (`change-password`, `verify-email`, `resend-verification`, `refresh`, `logout` no lo llevaban).
- **Infra:** la salida de las copias programadas va a `docker logs hwe_backup`;
  `BACKUP_HOUR_UTC` y `HWE_BACKUP_LOCK_MAX_AGE_MIN` llegan al contenedor; `backup.sh` toma los
  uploads del contenedor cuando no están en el host; CI valida el Caddyfile con Caddy 2.11 (la
  de producción); `wpcli` lleva `no-new-privileges`.
- **Frontend:** las preguntas de pagos (`geo.faq_payments`) se muestran en una segunda columna de
  la FAQ; las redes sociales del pie se resuelven a URL (antes un usuario enlazaba en relativo);
  el webhook de pago emite sus logs con el `requestId`. Se retiran exports sin uso
  (`fetchGraphQLAsViewer`, `validateForm`, `isOfferProduct`, `buildServiceJsonLd`…).
- **CI:** el job e2e define `WC_API_URL`/`WC_STORE_API_URL` contra el stub (la cuenta salía vacía y
  5 tests fallaban); Dependabot solo propone actualizaciones de seguridad.
- **Dependencias:** `postcss-selector-parser ^7.1.6` forzado en `@tailwindcss/typography`
  (GHSA-rj75-hqrm-r3gf).
- **Tests y docs:** `purchase.spec.ts` manda dirección de envío (la compra completa `E2E_FULL=1`
  pasa en vivo contra la pila de desarrollo); nuevo e2e de status HTTP de las fichas; guías
  corregidas (`--entrypoint wp wpcli`, `i18n.locales`, `COMPOSE_FILE`, mu-plugins de traducción,
  idempotencia, versión de cabecera por componente) y `NEXT_PUBLIC_SITE_NAME` retirada.

### Plugins de WordPress fijados
WPGraphQL **2.23.1** (incluye la corrección de 2.22.2), WooCommerce **10.9.4** y WooGraphQL
**1.0.3**, validados en un WordPress desechable (esquema, consultas del frontend y mensaje de
producto inexistente). Nuevo `backend/scripts/check-versions.sh` compara los plugins fijados con
la última release. WooCommerce 11 y Redis Object Cache 3 quedan fuera: ver
`docs/COMPATIBILITY.md`.

### Verificación y alcance
Verificado: lint, tipos, formato, paridad i18n, tests de frontend y de PHP, puerta anti-instancia y
`next build`; el e2e contra el stub (con módulos encendidos y la pasada sin módulos), también en el
CI del servidor; la compra completa (`E2E_FULL=1`) contra la pila de desarrollo;
`verify-modules.sh toggle` (9 módulos), `verify-security.sh` (también `--strict`) e integración
externa contra la pila en vivo; `examples/minimal-consumer`; el job «contrato»; y
`docker build --target prod`. Una auditoría independiente repasó el código y la pila; sus hallazgos
están corregidos arriba.

**No verificado en esta versión:**
- los webhooks de Wompi y Aval Pay contra el sandbox de cada pasarela (se prueban con firmas y una
  API simulada): se validan con las credenciales de cada cliente antes de cobrar;
- la actualización de una instancia real de v1 siguiendo `docs/UPGRADE.md` (se ensayó en una copia
  desechable, no en una instancia con datos);
- el arranque en producción tras Caddy con dominio real, el SMTP real y el CD con despliegue;
- los plugins actualizados con los mu-plugins propios en una pila real (validados sin ellos).

## [1.0.0] — 2026-07-14

### Añadido
- **Logo de marca** administrable desde HWE Control Center (`brand.logo`), consumido por el
  header heredado y expuesto en `/wp-json/hwe/v1/config`.
- **Menús gestionables desde WordPress**: locations `primary`/`footer` (+ variantes `_en`) en el
  tema headless, siembra de menú por defecto en `setup.sh`, helper de núcleo
  `lib/navigation/menu.ts` (`getMenu`) y consumo de referencia en header/footer heredados con
  fallback local. Contrato documentado en `docs/FRONTEND_CONNECT.md §A.6`.
- **Errores tipados** en el cliente GraphQL (`GraphQLClientError`: network/http/graphql/empty).
- **Guía de desarrollo de plugins** (`docs/PLUGIN_DEVELOPMENT.md`).
- **Ejemplo mínimo de integración** (`examples/minimal-consumer/`): consumidor Node del
  contrato (config pública + GraphQL + BFF) sin framework.
- **Banner Manager**: banners de portada administrables desde HWE Config (sección Banners),
  expuestos en la config pública, con parser en el núcleo (`parseBanners`) y el carrusel
  heredado (`HeroCarousel`) conectado como implementación de referencia.
- **Frontera núcleo/instancia ejecutable** (AGENTS.md §1.1): regla de lint que prohíbe que
  `lib/`, `app/api/` y `proxy.ts` importen de `components/**` (salvo `ui/`).
- **`docs/UPGRADE.md`**: procedimiento de actualización de instancias (remote `framework` +
  merge de tags de release), enlazado desde `README.md` y `docs/CREATE_INSTANCE.md`.

## [0.9.0] — 2026-07-14

### Corregido
- **ESLint funcional de nuevo**: `eslint.config.mjs` importa los flat configs nativos de
  `eslint-config-next` 16 (cargarlos vía FlatCompat rompía el validador eslintrc) y `eslint`
  baja a `^9` (rango soportado por los plugins que arrastra Next). Se retira `@eslint/eslintrc`.
- **Formato Prettier aplicado** a todo `src/` y `tests/` (122 archivos): `format:check` llevaba
  tiempo en rojo, invisible porque el lint estaba roto.

### Cambiado
- Se retiran `husky` y `lint-staged` (hook de pre-commit eliminado); la calidad la impone la CI.
- `CLAUDE.md` y el plan de implementación v1.0 (`docs/superpowers/plans/`) quedan versionados.

### Decisión de arquitectura: el framework es backend + BFF, no un generador de UI

#### Cambiado
- **Alcance del framework redefinido**: el núcleo reutilizable es WordPress headless
  (`backend/`) + el BFF de Next.js (`frontend/src/app/api/*`, `frontend/src/lib/*`) +
  `frontend/src/components/ui/*` (primitivas sin negocio). Todo lo demás del frontend
  (`components/**` salvo `ui/`, y las vistas de `app/[locale]/*`) pasa a considerarse código
  **heredado al clonar**, responsabilidad de cada instancia — el framework deja de prometer
  que se mantenga genérico o se actualice.
- **Documentación actualizada** para reflejar el límite: `AGENTS.md` (nueva §1.1), `README.md`,
  `docs/CREATE_INSTANCE.md` (§7 reescrita), `docs/FRONTEND_CONNECT.md` (reestructurado en
  Parte A — contrato backend/BFF estable — y Parte B — inventario de lo heredado, no
  mantenido), `docs/FRONTEND_BUILD.md`.

### Modo de desarrollo híbrido (WordPress + frontend nativos, DB/Redis en Docker)

#### Añadido
- **Documentación actualizada** para reflejar dos modos de desarrollo: Docker puro y
  híbrido (recomendado en Windows para evitar latencia de bind mounts).
- **Scripts de inicio local**: `start-local.bat` / `start-local.ps1` que establecen
  las variables de entorno necesarias para WordPress nativo y lo arrancan con
  `php -S`.
- **Puerto MariaDB 3307 expuesto** al host para que WordPress nativo pueda
  conectarse al contenedor Docker.

#### Cambiado
- `README.md`, `AGENTS.md`, `docs/INSTALL.md`, `docs/CONFIGURATION.md`:
  documentación actualizada con los dos modos de desarrollo.
- `docker-compose.yml`: puerto 3307:3306 para MariaDB, volumen wordpress_core
  compartido entre WordPress y wpcli, healthcheck optimizado.

### Auditoría y endurecimiento (remediación del plan `AUDITORIA-Y-PLAN-DE-IMPLEMENTACION.md`)

#### Corregido (flujos rotos — P0)
- **Checkout creaba pedidos de invitado** (`customer_id = 0`), lo que impedía al comprador
  pagar/ver su pedido y vaciaba el historial. Ahora el checkout reenvía el JWT a la Store API
  y, como salvaguarda idempotente, `ensureOrderOwner()` fija `customer_id` vía wc/v3.
- **CI E2E** arrancaba `next start` sin `next build` (falso verde): se añade el build previo.
- **Webhook `order.updated`** con lógica de "estado anterior" muerta: transición real vía
  Redis (`recordAndDiffStatus`) + dispatcher de efectos (`order-events.ts`).

#### Añadido (flujos incompletos — P1)
- **Verificación de email** (opcional): envío tras registro + expiración de token (24 h).
- **2FA endurecido**: secreto TOTP cifrado en reposo (AES-256-GCM), **códigos de recuperación**
  de un solo uso, `2fa-status` no público (secreto interno del BFF) y re-verificación al desactivar.
- **Analítica** real con consentimiento (Plausible/GA4) + eventos `add_to_cart` y `purchase`.
- **Meta de cliente atómica**: wishlist/direcciones serializadas con lock Redis (`lib/security/lock.ts`).

#### Seguridad (endurecimiento — P1/P2)
- **Guard de arranque** que aborta en producción con secretos por defecto/cortos (`secret-guard.ts`).
- **Revocación de sesión**: blocklist del access token en `logout`; `/api/auth/logout-all` rota
  el secreto JWT del usuario en WP.
- **SecretsStorage** del Control Center migrado a AES-256-GCM con clave dedicada `HWE_SECRETS_KEY`.
- **Rate-limit durable** en auth (fallback en memoria si Redis cae).
- **Anti-replay + rate-limit** en webhooks de pago y de WooCommerce (`lib/security/replay.ts`).
- **Anti-spoofing de `X-Forwarded-For`** (Next y WP) vía nº de proxies de confianza.

#### Infraestructura (P2)
- **Restauración probada**: `backend/scripts/restore.sh` + `docs/RUNBOOK.md`.
- **Caddy**: `/graphql` público restringido a POST/OPTIONS.
- **Hardening**: `security_opt: no-new-privileges` en todos los servicios de producción.
- **Sondas**: `/api/health/live` (liveness) y readiness estricta `GET /api/health?ready=1`.

#### Tests (P1)
- Unit (Vitest) de `origin`, `csrf`, `jwt`, `rate-limit`, `idempotency`, `lock`, `replay`,
  `secret-guard`, `request-ip`, `order-events`.
- E2E de **compra completa** (`tests/e2e/purchase.spec.ts`, opt-in `E2E_FULL=1`): regresión del fix de pedido-invitado.

#### Documentación (P1)
- `docs/RUNBOOK.md`, `docs/GO-LIVE.md`, `docs/COMPATIBILITY.md`; `AGENTS.md` actualizado al
  estado real (mapa del repo, flujos 6.4/6.5/6.6.1, gotchas, doc map §11).
- `.env.example` documenta las nuevas variables (analítica, 2FA, proxies, secretos, notificaciones).

#### Diferido a propósito
- **CSP con nonce** (rompería ISR/SSG) y **pasarela de pago real** (requiere credenciales y
  certificación). Ver el plan para el detalle.

### Añadido
- **Fase 8 — Calidad, CI/CD y observabilidad:**
  - Tests unitarios con **Vitest** (`tests/unit/`) para `lib/` (formato, firmas de
    pago, máquina de estados del pedido, validación, proveedor `noop`).
  - Scaffolding **Playwright** (`tests/e2e/`) con smoke tests (i18n, SEO, sonda de
    salud, barrera del BFF).
  - **CI** (`.github/workflows/ci.yml`): lint · type-check · formato · tests ·
    build + **secret scanning** (gitleaks).
  - **Prettier** + **lint-staged** + **husky** (hook pre-commit).
  - Sonda de salud `GET /api/health` (liveness/readiness con estado de Redis y WP)
    y `healthcheck` del servicio `frontend` en `docker-compose.yml`.
  - **Logging estructurado** con pino (`lib/observability/logger.ts`) e
    `instrumentation.ts` (captura de errores; punto de integración de Sentry).
  - **Dockerfile de producción** multi-stage (Next `output: "standalone"`, usuario
    no-root, healthcheck) y `target: dev` para el compose de desarrollo.
  - Script de **backup** de BD + uploads (`backend/scripts/backup.sh`).
- **Fase 9 — Empaquetado comercial:**
  - `LICENSE` (comercial) + `EULA.md`.
  - Documentación de cliente en `docs/`: `INSTALL`, `CONFIGURATION`,
    `CUSTOMIZATION`, `DEPLOYMENT`, `SECURITY`.
  - Páginas legales (privacidad, cookies, términos, devoluciones) localizadas
    bajo `/[locale]/legal/[slug]`, con enlaces en el pie.
  - White-label: marca del header desde `config/site.ts` / i18n; enlace "saltar al
    contenido" y mejoras de accesibilidad base.
  - Plantillas de issues y pull request (`.github/`).
  - Script de **datos demo** (`backend/scripts/seed-demo.sh`).

### Cambiado
- `next.config.mjs`: `output: "standalone"` para la imagen de producción.

## [1.0.0] — Base funcional (Fases 1–7)
- Fase 1 — Endurecimiento de seguridad base (cabeceras/CSP, CORS, hardening, Redis).
- Fase 2 — Autenticación JWT (cookies httpOnly + refresh transparente).
- Fase 3 — Proxy inverso a WooCommerce (BFF, `ck/cs` server-only, anti-IDOR).
- Fase 4 — CSRF + rate-limit + idempotencia.
- Fase 5 — E-commerce (catálogo ISR, carrito, checkout, cuenta, revalidación).
- Fase 6 — SEO + i18n (next-intl, sitemap, hreflang, JSON-LD).
- Fase 7 — Pagos: capa de pasarelas agnóstica (provider-agnostic) + proveedor `noop`.

[Sin publicar]: https://example.com/compare/v2.7.0...HEAD
[2.7.0]: https://example.com/compare/v2.6.0...v2.7.0
[2.6.0]: https://example.com/compare/v2.5.0...v2.6.0
[2.5.0]: https://example.com/compare/v2.4.0...v2.5.0
[2.4.0]: https://example.com/compare/v2.2.0...v2.4.0
[2.2.0]: https://example.com/compare/v2.1.0...v2.2.0
[2.1.0]: https://example.com/compare/v2.0.0...v2.1.0
[2.0.0]: https://example.com/compare/v1.0.0...v2.0.0
[1.0.0]: https://example.com/releases/v1.0.0
