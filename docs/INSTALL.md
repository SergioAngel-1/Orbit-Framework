# Instalación

Guía paso a paso para levantar la plantilla desde cero. Tiempo estimado: **< 30 min**.

## 1. Requisitos

- **Docker** y **Docker Compose** (v2+).
- **Node.js ≥ 20.18** (recomendado **24 LTS**, para frontend nativo).
- **PHP ≥ 8.4** (paridad con producción) con extensiones `mysqli`, `curl`, `mbstring`, `gd` (solo para el modo híbrido).
- Puertos libres: `3000` (frontend), `8080` (WordPress), `3307` (MariaDB) y `6379` (Redis) —
  `FRONTEND_PORT`, `WORDPRESS_PORT`, `DB_PORT` y `REDIS_PORT` en `.env`. Si esta pila
  convive con otra en la misma máquina, cada una necesita los suyos (`docs/CREATE_INSTANCE.md` §2).

## 2. Clonar y configurar variables

```bash
git clone <tu-repo> headless-web-ecosystem
cd headless-web-ecosystem
cp .env.example .env
cp frontend/.env.example frontend/.env.local
```

Genera secretos propios. En vez de copiar/pegar cada `openssl rand` a mano,
`generate-secrets.sh` los genera y los escribe directo en `.env` y
`frontend/.env.local` (idempotente: no rota secretos que ya hayas generado):

```bash
sh backend/scripts/generate-secrets.sh
```

<details>
<summary>Alternativa manual (Linux/macOS/Git Bash sin <code>sh</code>, o Windows)</summary>

```bash
# Secreto JWT (debe coincidir en WordPress y frontend)
openssl rand -base64 64    # -> GRAPHQL_JWT_AUTH_SECRET_KEY
openssl rand -base64 32    # -> CSRF_SECRET
openssl rand -hex 32       # -> WC_WEBHOOK_SECRET
openssl rand -hex 32       # -> HWE_REVALIDATION_SECRET
openssl rand -base64 32    # -> NOOP_INTEGRITY_SECRET (sandbox de pagos)
```

En **Windows PowerShell** (sin openssl), pega esta función y genera con
`New-Secret 64` (base64) o `New-Secret 32 -Hex`:

```powershell
function New-Secret { param([int]$Bytes=32,[switch]$Hex)
  $b=[byte[]]::new($Bytes); [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  if($Hex){ ([BitConverter]::ToString($b) -replace '-').ToLower() } else { [Convert]::ToBase64String($b) } }

New-Secret 64          # -> GRAPHQL_JWT_AUTH_SECRET_KEY
New-Secret 32          # -> CSRF_SECRET / NOOP_INTEGRITY_SECRET
New-Secret 32 -Hex     # -> WC_WEBHOOK_SECRET / HWE_REVALIDATION_SECRET
```

Copia cada valor a mano en `.env` **y** `frontend/.env.local` (los que
apliquen a ambos — ver cabecera de `backend/scripts/generate-secrets.sh`
para la lista exacta por archivo).

</details>

> Detalle completo de cada variable en [CONFIGURATION.md](./CONFIGURATION.md).

## 3. Primer arranque (WP-CLI)

Arranca la infraestructura e instala WordPress + plugins. **Se hace una sola vez, independientemente del modo de desarrollo.**

```bash
docker compose up -d db redis
docker compose run --rm wpcli
```

La primera vez, Compose construye las imágenes de WordPress y de WP-CLI (la oficial más la extensión
PhpRedis, `backend/docker/`): tarda un par de minutos y necesita Internet (`pecl.php.net`). Las
siguientes salen de la caché de capas. En el modo híbrido (WordPress nativo) la extensión es
opcional: sin ella, Redis Object Cache usa Predis.

## 4. Generar las claves de WooCommerce (`ck`/`cs`)

```bash
docker compose run --rm --user "$(id -u):$(id -g)" --entrypoint /bin/sh wpcli /scripts/generate-woo-keys.sh
```

Escribe `WC_CONSUMER_KEY`/`WC_CONSUMER_SECRET` directamente en `.env` y
`frontend/.env.local` (el `docker-compose.yml` monta ambos archivos dentro
del contenedor `wpcli` para esto). El `--user "$(id -u):$(id -g)"` es
importante: hace que el proceso escriba como tu usuario del host (dueño real
de esos archivos, que deben quedarse en modo `600`) en vez de como
`www-data:33` del contenedor — sin él, la escritura automática falla
silenciosamente y hay que copiar las claves a mano. Si prefieres el
comportamiento anterior (solo imprimir, copiar/pegar a mano), añade
`--print-only` (y entonces el `--user` ya no hace falta).

## 5. (Opcional) Cargar datos demo

```bash
docker compose run --rm --entrypoint /bin/sh wpcli /scripts/seed-demo.sh
```

## 6. Elegir modo de desarrollo

### Opción A: Todo en Docker

```bash
docker compose up -d --build
```

| Servicio   | URL                   | Descripción                 |
|------------|-----------------------|-----------------------------|
| `db`       | `127.0.0.1:${DB_PORT:-3307}` (solo loopback) | MariaDB 11 |
| `wordpress`| http://localhost:8080 | WordPress (Headless CMS)    |
| `redis`    | `127.0.0.1:${REDIS_PORT:-6379}` (solo loopback) | Cache + rate-limit |
| `frontend` | http://localhost:3000 | Next.js (dev, hot-reload)   |

> **Los puertos se publican solo en `127.0.0.1`.** Así el modo híbrido sigue
> funcionando (WordPress nativo y `npm run dev` en la misma máquina ven la DB y
> Redis en `127.0.0.1`), pero MariaDB, Redis y WordPress no quedan alcanzables
> desde la red local. Si necesitas probar desde el móvil, publica a propósito
> (`docker compose run -p …` o un override) y vuelve a cerrarlo después.

### Opción B: Híbrido (WordPress + frontend nativos, recomendado)

Evita la lentitud de los bind mounts Docker en Windows. **Requiere PHP ≥ 8.3.**

```bash
# 1. Infraestructura (Docker)
docker compose up -d db redis

# 2. WordPress nativo
C:\Users\sergi\wp-hwe\start-local.bat
# (alternativa manual: WORDPRESS_DB_HOST=127.0.0.1:3307 php -S 0.0.0.0:8080 -t C:\Users\sergi\wp-hwe)

# 3. Frontend nativo
cd frontend
npm install
npm run dev
```

> **Secreto interno.** El mu-plugin `hwe-bff-only` solo atiende a GraphQL, la Store API y
> `hwe/v1/auth|consent` si la petición trae la firma interna `X-HWE-Internal-Signature` (el BFF la
> calcula con `HWE_REVALIDATION_SECRET` como clave; el secreto no viaja) o viene de WP-CLI. En este modo, define el **mismo valor** que
> tienes en `frontend/.env.local` en el `wp-config.php` del WordPress nativo:
> `define( 'HWE_REVALIDATION_SECRET', '…' );`. Sin él, el catálogo, el carrito y el login
> responden 404 y el log de PHP registra `[hwe] bff-only: …`.

| Servicio   | Dónde corre     | Puerto | URL                   |
|------------|-----------------|--------|-----------------------|
| **MariaDB**| Docker          | `DB_PORT` (`3307` por defecto) | `127.0.0.1:3307` (loopback) |
| **Redis**  | Docker          | `REDIS_PORT` (`6379` por defecto) | `127.0.0.1:6379` (loopback) |
| **WordPress**| Nativo (PHP)  | `8080` | http://localhost:8080 |
| **Frontend**| Nativo (Node) | `3000` | http://localhost:3000 |

## Verificar (ambos modos)

- Tienda: <http://localhost:3000>
- WordPress (admin): <http://localhost:8080/wp-admin> (usuario/clave del `.env`)
- Sonda de salud: <http://localhost:3000/api/health>

```bash
cd frontend
npm run type-check
npm run lint
npm run test
npm run build        # verificación definitiva
```

## Troubleshooting

| Síntoma | Causa probable | Solución |
|--------|----------------|----------|
| `Couldn't find next-intl config` | Falta `export default nextConfig` | No edites `next.config.mjs` sin mantener el export |
| El catálogo sale vacío | WooCommerce sin productos | Ejecuta `seed-demo.sh` o crea productos en `/wp-admin` |
| `wc_no_credentials` en `/api/store/*` | Falta `ck/cs` en `.env` o `.env.local` | Repite el paso 4 y reinicia el frontend |
| 403 en escrituras (`/api/*`) | `ALLOWED_ORIGIN` no coincide | Ajusta `ALLOWED_ORIGIN` al origen real |
| Imágenes de producto rotas | Dominio no permitido en `next/image` | Revisa `remotePatterns` en `next.config.mjs` |
| Catálogo, carrito o login responden 404 aunque WordPress funciona | El secreto interno no coincide (o falta) entre el frontend y WordPress | Mismo `HWE_REVALIDATION_SECRET` en `frontend/.env.local` y en `wp-config.php`; mira el log de PHP (`[hwe] bff-only: …`) |
| MySQL connection error (WP nativo) | `WORDPRESS_DB_HOST` incorrecto | Asegura `127.0.0.1:3307` y que MariaDB esté levantada |

Más detalle de despliegue en producción: [DEPLOYMENT.md](./DEPLOYMENT.md).
