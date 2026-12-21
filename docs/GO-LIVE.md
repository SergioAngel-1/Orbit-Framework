# Checklist "de cero a producción"

> Lista de verificación para pasar de un clon limpio a una tienda en producción
> de forma segura. Complementa a `docs/INSTALL.md` y `docs/DEPLOYMENT.md`.
> Marca cada casilla antes de abrir al público.

## 1. Secretos (bloqueante)

> El **guard de arranque** del frontend (`lib/security/secret-guard.ts`) **aborta el
> boot en producción** si algún secreto sigue con valor por defecto o mide <24
> caracteres. Esto es intencional: prefiere fallar al arrancar que servir inseguro.

- [ ] `cp .env.prod.example .env.prod` y completar **todos** los valores.
- [ ] Generar secretos reales (no `changeme-*`):
  - [ ] `GRAPHQL_JWT_AUTH_SECRET_KEY` — `openssl rand -base64 64` (idéntico en WP y frontend).
  - [ ] `CSRF_SECRET` — `openssl rand -base64 32`.
  - [ ] `WC_WEBHOOK_SECRET` — `openssl rand -hex 32` (y configurarlo en el webhook de Woo).
  - [ ] `HWE_REVALIDATION_SECRET` — `openssl rand -hex 32` (idéntico en WP y frontend).
  - [ ] `HWE_SECRETS_KEY` — `openssl rand -base64 48` (cifrado de secretos del Control Center).
  - [ ] Contraseñas de DB (`MYSQL_PASSWORD`, `MYSQL_ROOT_PASSWORD`).
  - [ ] `WP_ADMIN_PASSWORD` — fuerte y única, **obligatoria**: `setup.sh` ya no cae en `admin` y el compose de producción no arranca sin ella. `wp-login.php` limita a 5 intentos cada 5 min por IP.
- [ ] `WC_CONSUMER_KEY` / `WC_CONSUMER_SECRET` generados con `generate-woo-keys.sh`.
- [ ] Verificar que **ningún** secreto está en el repo (`gitleaks` corre en CI).
- [ ] `.env.prod` con permisos `600` y propiedad del usuario de operación (`chmod 600 .env.prod`).
      Todos los secretos viajan como variables de entorno del contenedor: quien pueda leer
      `/proc/1/environ` o `docker inspect` (es decir, quien esté en el grupo `docker`) los ve
      todos, incluidos los que descifran los secretos del Control Center. El grupo `docker` es,
      de hecho, la frontera de confianza: trátalo como acceso root.

## 2. Dominios y red

- [ ] `PUBLIC_DOMAIN` y `ACME_EMAIL` definidos (Caddy emitirá TLS automático).
- [ ] `ALLOWED_ORIGIN`, `NEXT_PUBLIC_SITE_URL`, `HEADLESS_ALLOWED_ORIGINS` → tu dominio real.
- [ ] `HWE_REVALIDATION_SECRET` es el mismo en el frontend y en WordPress (secreto interno BFF ↔ WP): sin él, GraphQL y la Store API responden 404.
- [ ] `WORDPRESS_PUBLIC_URL` (origen público de WordPress, para sus imágenes) está en el build de la imagen del frontend; no existe URL pública de GraphQL.
- [ ] `TRUSTED_PROXY_COUNT=1` (Caddy delante); Compose la pasa al frontend y a WordPress
      (`HWE_TRUSTED_PROXY_COUNT`). Con un CDN en modo proxy delante de Caddy, `2` y los rangos del
      CDN en `trusted_proxies` de Caddy: el núcleo solo lee `X-Forwarded-For`, no la cabecera
      propia del CDN (`DEPLOYMENT.md`, «IP real detrás de un CDN»).
- [ ] DNS `A`/`AAAA` del dominio (y `www`) apuntando al servidor.

## 3. Despliegue

- [ ] `docker compose -f docker-compose.prod.yml --env-file .env.prod build frontend` (pasa los build-args que el build congela; falla pronto sin `WORDPRESS_PUBLIC_URL`).
- [ ] Tras el primer arranque y cada despliegue: `sh backend/scripts/warm-cache.sh https://<dominio>` (el CD ya lo hace).
- [ ] Volumen de la base de datos creado una vez (`docker volume create hwe_db_data`, o el nombre de `HWE_DB_VOLUME`; con una instalación previa, el nombre del volumen que ya tienes).
- [ ] `COMPOSE_FILE=docker-compose.prod.yml` en `.env.prod` (sin `-f`, compose usaría el de desarrollo).
- [ ] Primer arranque: `docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm wpcli`.
- [ ] Levantar: `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d`.
- [ ] `WORDPRESS_DEBUG=0` y `WP_ENVIRONMENT_TYPE=production` (la introspección GraphQL se apaga).
- [ ] Tras cada `pull` de la imagen de WordPress, actualizar el **core** del volumen
      (`run --rm wpcli /scripts/update-core.sh --apply <versión>` + `restart wordpress`): subir la
      etiqueta no lo actualiza. Ver `docs/RUNBOOK.md` §10.
- [ ] Copias de seguridad **cifradas** y verificadas fuera del servidor (`docs/RUNBOOK.md` §1):
      `BACKUP_AGE_RECIPIENTS` con la clave privada fuera del servidor, `BACKUP_RCLONE_REMOTE` con
      la capa `docker-compose.backup-offsite.yml`, y `docker logs <prefijo>_backup` sin avisos
      «SIN CIFRAR» ni «SIN COPIA FUERA DEL SERVIDOR».
- [ ] Retención de imágenes del registro en el servidor (no solo `image prune -f`, que deja las
      etiquetadas): guarda las N últimas para poder volver atrás sin llenar el disco.

## 4. Pagos

- [ ] Elegir una pasarela **real** y `PAYMENT_CURRENCY` en Control Center → Pagos o con
      `PAYMENT_PROVIDER` (`wompi`, `avalpay`…). `noop` es solo de pruebas: en producción el
      arranque aborta con `PAYMENT_PROVIDER=noop`, no se activa aunque quede guardada, y su
      webhook responde 404. Sin pasarela, el cobro responde 503.
- [ ] Integrar la pasarela real (credenciales server-only) — ver `AGENTS.md §6.8`.
- [ ] Configurar el **webhook de la pasarela** → `/api/payments/webhook/<provider>` y probar
      un pago de extremo a extremo (estado `pending` → `processing` por webhook firmado).

## 5. Contenido y catálogo

- [ ] Productos, categorías y páginas legales reales (no datos demo).
- [ ] Webhook de WooCommerce → `/api/revalidate` con `WC_WEBHOOK_SECRET` (catálogo fresco).
- [ ] **SMTP configurado** en *Ajustes → HWE Config → Integraciones* (host, puerto, cifrado, usuario, contraseña, remitente). Cubre reset de contraseña, verificación de email y emails de pedido.
- [ ] **Email de prueba enviado** desde el panel (botón "Enviar email de prueba") y recibido **fuera de spam**.
- [ ] **SPF, DKIM y DMARC** del dominio remitente configurados en DNS (decisivo para la entregabilidad).

## 6. Analítica y legal

- [ ] Servicios de analítica y publicidad configurados en Control Center → Analítica y marketing (solo se cargan **tras consentimiento**); `CSP_ANALYTICS_PROVIDERS` estrecha la CSP a los que uses y `CSP_EXTRA_*_SRC` añade los orígenes que el framework no conoce (solo `https://`; hay que reconstruir la imagen).
- [ ] Revisar textos legales (`/[locale]/legal/*`) con tu información real.

## 6 bis. SEO y visibilidad

Todo el SEO técnico ya viene hecho (metadatos, canónicas, hreflang, JSON-LD, sitemap segmentado,
`robots.txt`, `llms.txt`); lo que queda es configuración y comprobación.

**Antes de abrir**
- [ ] Control Center → Buscadores e IA → *Indexación por defecto* en **Indexar todo**, y `HWE_NOINDEX` vacía
      en el `.env` de producción. Si venís de staging, compruébalo dos veces: el ajuste del panel
      viaja con la base de datos. Con el panel en `noindex` y sin la guarda, el log deja el evento
      `seo.site_noindex`.
- [ ] `curl -s https://<dominio>/robots.txt`: sin `Disallow: /` en el grupo `*` y con la línea
      `Sitemap:` apuntando al dominio real (si falta, la config de WordPress no está llegando).
- [ ] `curl -s https://<dominio>/sitemap.xml`: índice con `paginas`, `catalogo` y `blog`; abre
      `sitemap/catalogo.xml` y comprueba que salen las fichas con el dominio real.
- [ ] Datos de producto completos en Control Center → Buscadores e IA: marca, coste de envío (importe o rango),
      plazos de preparación y tránsito, y política de devoluciones (días, método, quién paga).
      En WooCommerce, **SKU** y **GTIN/EAN** en cada producto que los tenga.
- [ ] Entidad de marca en Control Center → Buscadores e IA: logo, fecha de fundación, nombres alternativos y
      redes sociales (`sameAs`).
- [ ] Si la tienda sustituye a una web anterior: lista de sus URLs (su sitemap o Search Console →
      Páginas) declarada en `redirects` del registro de la instancia (`docs/CREATE_INSTANCE.md`),
      y las de extensión (`.html`, `.php`) en Caddy. Prueba 5–10 con `curl -I`: un solo salto, 301.

**El día del lanzamiento**
- [ ] **Google Search Console**: propiedad de dominio (registro DNS) o código en Control Center →
      Buscadores e IA; envía `https://<dominio>/sitemap.xml` (el índice, no los segmentos).
- [ ] **Bing Webmaster Tools**: código `msvalidate.01` en Control Center → Buscadores e IA (o importar desde
      Search Console) y el mismo sitemap. Bing alimenta también a DuckDuckGo, Yahoo y ChatGPT Search.
- [ ] `INDEXNOW_KEY` en el `.env` (`openssl rand -hex 16`) y `curl https://<dominio>/indexnow.txt`
      devuelve la clave: cada cambio de producto se anuncia al momento a Bing y Yandex.
- [ ] `curl https://<dominio>/.well-known/security.txt` (RFC 9116): sale con `Contact: mailto:` del correo
      de Control Center → Legal y con `Expires` futuro; sin correo responde 404. Si el contacto de
      seguridad no es el de atención al cliente, la instancia sirve su propio fichero (ver el CHANGELOG).
- [ ] **Prueba de resultados enriquecidos** (search.google.com/test/rich-results) sobre una ficha
      con oferta, una con variaciones, una categoría y una entrada del blog: `Product` sin errores
      y con `offers` (precio igual al de la página), `BreadcrumbList`, `CollectionPage`, `Article`.
- [ ] **Merchant Center** (opcional, recomendado): listados gratuitos con la ficha como fuente; los
      datos estructurados de envío y devoluciones ya están en cada producto.

**Primeras semanas**
- [ ] Search Console → Páginas: las fichas pasan a «Indexadas» y no hay «Duplicada sin canónica
      seleccionada por el usuario» ni «Rastreada: actualmente sin indexar» en masa.
- [ ] Search Console → Mejoras: «Fragmentos de productos» y «Fichas de comerciante» sin errores.
- [ ] Ninguna URL de la web anterior devolviendo 404 en el informe de rastreo.

## 7. Operación

- [ ] Backups activados (contenedor `backup` o cron) y copiándose **fuera del servidor**.
- [ ] **Restore probado** en staging con `backend/scripts/restore.sh` desde una copia **bajada del
      remoto y descifrada** con la clave privada (`docs/RUNBOOK.md` §2).
- [ ] Sondas configuradas en tu orquestador: liveness `/api/health/live`, readiness `/api/health?ready=1`.
- [ ] Sentry (opcional): DSN en Control Center → Servicios y privacidad (o `SENTRY_DSN`), párrafo de Sentry en la política de privacidad (`docs/OBSERVABILITY.md` §2.4) y revisión de logs (`pino`).

## 8. Endurecimiento opcional (probarlo en staging antes)

La plantilla aplica `no-new-privileges` en todos los servicios y `cap_drop: ALL` en caddy, redis,
frontend, wp-cron y backup. Queda pendiente, y conviene probarlo en staging:

- [ ] `cap_drop: ALL` + `cap_add` mínimas en `wordpress` (CHOWN, DAC_OVERRIDE, SETUID, SETGID,
      NET_BIND_SERVICE) y `user: 999:999` en `db` tras el primer init.
- [ ] `read_only: true` + `tmpfs` en `frontend` (con el volumen `next_cache`) y en `caddy`
      (con `/data` y `/config`).
- [ ] Sacar `wp-content` del checkout (hoy es un bind del árbol de git y `setup.sh` escribe
      plugins ahí): un `git reset --hard` no revierte plugins y un rollback de imagen tampoco.
- [ ] `container_name` fijo impide que dos entornos convivan en el mismo host (blue/green).
- [ ] Frontend de desarrollo como usuario no-root (`user:` + `security_opt`), probando antes que
      los volúmenes de `node_modules`/`.next` son escribibles.

## 9. Verificación final

- [ ] `cd frontend && npx tsc --noEmit && npx next lint && npx next build` en verde.
- [ ] `npm test` (unitarios) en verde; e2e de compra (`E2E_FULL=1`) contra una pila de
      **desarrollo/híbrido** sembrada (la pasarela `noop` solo existe fuera de producción) o con
      una pasarela de sandbox real.
- [ ] Recorrido manual: registro → (2FA opcional) → carrito → checkout → pago → pedido visible en cuenta.
- [ ] Cabeceras de seguridad presentes (CSP, HSTS en prod) y `/wp-admin` accesible solo por HTTPS.
- [ ] `node tools/doctor.mjs --frontend https://<dominio> --wordpress <url-de-WordPress>` sin ningún
      `fail`. Ejecútalo desde un host que alcance WordPress (en producción no está publicado): el
      check 1 necesita `HWE_REVALIDATION_SECRET` (del entorno o de `.env`) y `brand.url` debe ser el
      mismo origen HTTPS del frontend.
