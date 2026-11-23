# ============================================================================
#  Dockerfile multi-stage — Frontend Next.js
#
#  Targets:
#    - dev  : entorno de desarrollo con hot-reload (lo usa docker-compose).
#    - prod : imagen de producción mínima (Next standalone, usuario no-root).
#
#  Compose construye `--target dev`. Para producción:
#    docker build --target prod \
#      --build-arg WORDPRESS_PUBLIC_URL=https://cms.example.com \
#      -t hwe-frontend:prod ./frontend
#  (el workflow de CD y `docker compose -f docker-compose.prod.yml build
#  frontend` ya pasan los argumentos; ver «Variables que se CONGELAN»).
# ============================================================================

# ---------- Base común ----------
# El tag fija el MINOR (24.22): `node:24-alpine` es un major flotante y dos
# builds del mismo commit podían salir con Node distinto (una regresión de
# runtime entrando sin pasar por CI). Los parches de seguridad dentro de 24.22
# siguen llegando con `pull`; el bump de minor es un cambio revisable.
FROM node:24.22-alpine AS base
WORKDIR /app
# libc6-compat: algunas dependencias nativas lo requieren en Alpine.
RUN apk add --no-cache libc6-compat

# ---------- Dependencias (cacheables) ----------
FROM base AS deps
COPY package.json package-lock.json* ./
# `scripts/` entra AQUÍ, antes del `npm ci`, porque el `postinstall` parchea el
# `next` instalado (scripts/patch-next-isr-headers.mjs). El `next build` corre en
# el stage siguiente con ESTE `node_modules`, así que el parche llega al
# artefacto de producción. Sin esta copia el `npm ci` fallaría por script
# inexistente, y silenciarlo sería peor: producción se quedaría sin el parche
# que desarrollo sí tiene.
#
# El coste es que editar cualquier script invalida la capa de dependencias. Se
# acepta: cambian poco, y una capa de más pesa menos que un bug solo de prod.
COPY scripts ./scripts
RUN npm ci

# ---------- Build de producción ----------
FROM base AS builder
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules

# ----------------------------------------------------------------------------
#  Variables que se CONGELAN en el build. Inyectarlas en el contenedor NO
#  sirve: Next las resuelve una sola vez aquí y las hornea en el artefacto.
#
#   - WORDPRESS_PUBLIC_URL: `next.config.mjs` la lee para construir la CSP
#     (`img-src`) y los `remotePatterns` de next/image, y esos acaban en
#     `routes-manifest.json`. Sin ella la imagen servía una CSP que autorizaba
#     `http://localhost:8080` en lugar del dominio real del CMS.
#   - WORDPRESS_INTERNAL_API_URL: también autoriza el origen interno en los
#     `remotePatterns` (el optimizador de imágenes llega a WordPress por ahí) y
#     es el endpoint contra el que el prerender hace fetch en servidor. Si el
#     build no alcanza WordPress (el runner de CI), déjalo vacío: las páginas
#     horneadas usan la config por defecto y ISR las regenera al primer acceso
#     tras el despliegue.
#   - NEXT_PUBLIC_SITE_URL: fallback de `brand.url` si el CMS no responde.
#   - CSP_ANALYTICS_PROVIDERS: estrecha los hosts de analítica autorizados en la
#     CSP. La CSP la evalúa `next.config.mjs` al construir.
#   - CSP_EXTRA_SCRIPT_SRC / CSP_EXTRA_CONNECT_SRC / CSP_EXTRA_IMG_SRC: añaden
#     orígenes https a esa misma CSP (audiencias de Google Ads, Conversions API,
#     CDN propia…). Aditivas y validadas (`frontend/csp-extra-hosts.mjs`); sin
#     ellas la cabecera es idéntica. También se leen al construir.
#   - SENTRY_DSN / NEXT_PUBLIC_SENTRY_DSN: OPCIONALES. Lo normal es pegar el DSN
#     en HWE Control Center → Integraciones, que se aplica sin reconstruir. Si
#     se hornean aquí, mandan sobre el del panel (el público se inlinea en el JS
#     del cliente). `NEXT_PUBLIC_SENTRY_REPLAY=true` activa replay (opt-in) y
#     `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` (0–1) las trazas del navegador
#     (por defecto 0: solo errores).
#   - SENTRY_ORG / SENTRY_PROJECT / SENTRY_AUTH_TOKEN: OPCIONALES. Con las tres,
#     el build sube los source maps a Sentry y los borra del artefacto (no se
#     sirven en público). Sin ellas el build no cambia ni avisa. El token es un
#     secreto: va solo como ARG (lo ven los RUN de esta etapa; nunca un ENV, ni
#     llega a la imagen final, que es otra etapa).
#   - Ritmo y paciencia del prerender (solo afectan al BUILD, no al artefacto):
#     sin valor, Next y el cliente GraphQL usan sus defaults.
#   - NEXT_ROUTER_STALE_DYNAMIC: opt-in, segundos que el router del cliente
#     reutiliza una vista dinámica ya visitada (`scripts/router-stale-times.mjs`).
#     Se hornea en el JS del cliente; sin ella, el defecto de Next (0).
#
#  ORDEN: este bloque va ANTES de `COPY . .` a propósito. El builder clásico
#  (obligado si el build necesita `build.network`, ver docker-compose.prod.yml)
#  commitea una capa por instrucción, y con el bloque DETRÁS del COPY su capa
#  padre sería nueva en CADA despliegue: ninguna podría cachearse. Delante,
#  mientras los valores no cambien —y no cambian: son dominios y ritmos— son
#  cache hit. No toca la caché de dependencias: `node_modules` entra por
#  `COPY --from=deps`, de otra etapa.
# ----------------------------------------------------------------------------
ARG WORDPRESS_PUBLIC_URL
ARG WORDPRESS_INTERNAL_API_URL
ARG NEXT_PUBLIC_SITE_URL
ARG CSP_ANALYTICS_PROVIDERS
ARG CSP_EXTRA_SCRIPT_SRC
ARG CSP_EXTRA_CONNECT_SRC
ARG CSP_EXTRA_IMG_SRC
ARG SENTRY_DSN
ARG NEXT_PUBLIC_SENTRY_DSN
ARG NEXT_PUBLIC_SENTRY_REPLAY
ARG NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE
ARG SENTRY_ORG
ARG SENTRY_PROJECT
# Token de Sentry para subir source maps (opcional, secreto). Solo ARG, a propósito
# SIN su línea en el ENV de abajo: Docker expone los ARG como variables de entorno a
# los RUN de esta etapa (`npm run build` lo ve) y no queda en ningún ENV ni en la
# imagen final, que es otra etapa.
ARG SENTRY_AUTH_TOKEN
ARG NEXT_STATIC_GENERATION_MAX_CONCURRENCY
ARG NEXT_STATIC_GENERATION_MIN_PAGES_PER_WORKER
ARG NEXT_STATIC_PAGE_GENERATION_TIMEOUT
ARG GRAPHQL_TIMEOUT_MS
ARG CONFIG_TIMEOUT_MS
ARG PRERENDER_LONG_TAIL
ARG NEXT_IMAGE_FORMATS
ARG NEXT_IMAGE_MIN_CACHE_TTL
ARG NEXT_ROUTER_STALE_DYNAMIC
ENV WORDPRESS_PUBLIC_URL=$WORDPRESS_PUBLIC_URL \
    WORDPRESS_INTERNAL_API_URL=$WORDPRESS_INTERNAL_API_URL \
    NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    CSP_ANALYTICS_PROVIDERS=$CSP_ANALYTICS_PROVIDERS \
    CSP_EXTRA_SCRIPT_SRC=$CSP_EXTRA_SCRIPT_SRC \
    CSP_EXTRA_CONNECT_SRC=$CSP_EXTRA_CONNECT_SRC \
    CSP_EXTRA_IMG_SRC=$CSP_EXTRA_IMG_SRC \
    SENTRY_DSN=$SENTRY_DSN \
    NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN \
    NEXT_PUBLIC_SENTRY_REPLAY=$NEXT_PUBLIC_SENTRY_REPLAY \
    NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE=$NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE \
    SENTRY_ORG=$SENTRY_ORG \
    SENTRY_PROJECT=$SENTRY_PROJECT \
    NEXT_STATIC_GENERATION_MAX_CONCURRENCY=$NEXT_STATIC_GENERATION_MAX_CONCURRENCY \
    NEXT_STATIC_GENERATION_MIN_PAGES_PER_WORKER=$NEXT_STATIC_GENERATION_MIN_PAGES_PER_WORKER \
    NEXT_STATIC_PAGE_GENERATION_TIMEOUT=$NEXT_STATIC_PAGE_GENERATION_TIMEOUT \
    GRAPHQL_TIMEOUT_MS=$GRAPHQL_TIMEOUT_MS \
    CONFIG_TIMEOUT_MS=$CONFIG_TIMEOUT_MS \
    PRERENDER_LONG_TAIL=$PRERENDER_LONG_TAIL \
    NEXT_IMAGE_FORMATS=$NEXT_IMAGE_FORMATS \
    NEXT_IMAGE_MIN_CACHE_TTL=$NEXT_IMAGE_MIN_CACHE_TTL \
    NEXT_ROUTER_STALE_DYNAMIC=$NEXT_ROUTER_STALE_DYNAMIC

# Falla PRONTO y con un mensaje claro en vez de hornear una imagen con la CSP y
# los remotePatterns apuntando a localhost — el fallo silencioso que esto viene a
# evitar. Solo afecta al target `prod`; `dev` no pasa por aquí.
RUN test -n "$WORDPRESS_PUBLIC_URL" || ( \
      echo "ERROR: falta --build-arg WORDPRESS_PUBLIC_URL." >&2; \
      echo "       Se hornea en la CSP y en los remotePatterns de next/image;" >&2; \
      echo "       pasarla solo por 'environment' del contenedor NO tiene efecto." >&2; \
      exit 1 )

COPY . .

RUN npm run build

# ---------- Runtime de producción (standalone) ----------
FROM node:24.22-alpine AS prod
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

# Metadatos OCI: trazabilidad de la imagen en el registro (y de qué commit salió,
# si el CD pasa `OCI_REVISION`). `source`/`revision` van vacíos por defecto para
# que la plantilla no fije un repositorio ajeno.
ARG OCI_SOURCE=""
ARG OCI_REVISION=""
LABEL org.opencontainers.image.title="HWE Orbit frontend" \
      org.opencontainers.image.description="Frontend Next.js (App Router) + BFF" \
      org.opencontainers.image.source=$OCI_SOURCE \
      org.opencontainers.image.revision=$OCI_REVISION

# `libc6-compat` también aquí: el stage `base` lo tiene, pero `prod` parte de la
# imagen limpia, y sharp (next/image) es una dependencia nativa. `apk upgrade`
# recoge los parches de Alpine del momento del build: el `pull` del tag de Node
# no los trae, y esta imagen no se reconstruye sola.
RUN apk add --no-cache libc6-compat && apk upgrade --no-cache

# Usuario sin privilegios.
RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

# Solo lo necesario para arrancar: server.js + estáticos + public.
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Destino de la caché de Next (`<distDir>/cache`: ISR, fetch-cache e imágenes).
#
# Se crea AQUÍ, ya con el dueño correcto, porque `docker-compose.prod.yml` monta
# un volumen con nombre en `/app/.next/cache`: Docker copia el contenido y los
# permisos del directorio de la imagen al inicializar el volumen, así que si no
# existiera el volumen nacería propiedad de root y el proceso `nextjs` (uid 1001)
# no podría escribir — cada página e imagen se regeneraría sin poder cachearse.
# `images/` va incluido: `next/image` escribe ahí y falla si no existe.
RUN mkdir -p .next/cache/images && chown -R nextjs:nodejs .next/cache

USER nextjs
EXPOSE 3000

# Healthcheck nativo de la imagen (independiente del de compose). Liveness: no
# toca Redis ni WordPress (la readiness la decide el despliegue con ?ready=1).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]

# ---------- Desarrollo (hot-reload) ----------
#
# Va AL FINAL, después de `prod`, y el orden es funcional, no estético. El
# builder clásico (no BuildKit) NO salta los stages que el target no necesita:
# recorre el Dockerfile ENTERO hasta el target, en orden de fichero. Con este
# stage entre `deps` y `builder`, cada build de producción con ese builder
# ejecutaría sus dos COPY —`node_modules` completo y todo el contexto— para
# tirarlos a la basura. Detrás de `prod` no se construye nunca en producción, y
# `--target dev` lo sigue construyendo igual.
FROM base AS dev
ENV NODE_ENV=development
ENV HOSTNAME=0.0.0.0
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE 3000
CMD ["npm", "run", "dev"]
