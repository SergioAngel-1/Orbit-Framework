# Observabilidad y operación

> Cómo se observan, correlacionan y alertan las peticiones, y qué política de
> retención y datos personales (PII) se aplica a los logs. Complementa a
> `docs/RUNBOOK.md` (procedimientos) y a `docs/SECURITY.md` (modelo de amenazas).

---

## 1. Correlación de peticiones (request-id)

Cada petición lleva un identificador único que atraviesa toda la pila, de modo
que sus logs en Caddy, Next y WordPress se pueden cruzar.

```
Navegador
   │  (sin id de confianza)
   ▼
Caddy ── genera X-Request-Id = {http.request.uuid} y lo inyecta ──► upstream
   │                                                   (Caddyfile: request_header)
   ▼
Next.js (proxy.ts) ── reutiliza el X-Request-Id entrante o crea uno;
   │   lo reenvía a los Route Handlers (request) y lo DEVUELVE en la respuesta
   │   (lib/observability/request-id.ts)
   ▼
Route Handler ── runWithRequestId(id, …)  (lib/observability/request-context.ts)
   │   pone el id en un AsyncLocalStorage
   ▼
Clientes WP (graphql-client / woocommerce/client / store-client)
        añaden X-Request-Id a cada llamada server-to-server ──► WordPress
```

- **Cómo seguir una petición:** toma el `X-Request-Id` de la respuesta (o del log
  de Caddy) y filtra por `requestId` en los logs del frontend (pino) y por
  `X-Request-Id` en los logs/acceso de WordPress.
- **Propagación automática a WP:** ocurre dentro de `runWithRequestId(...)`. El
  webhook de pago ya lo envuelve; para extender la correlación a otro handler,
  envuelve su lógica igual:
  ```ts
  const requestId = getOrCreateRequestId(request.headers);
  return runWithRequestId(requestId, async () => { /* … */ });
  ```
  y usa `requestLogger()` para que cada línea lleve el `requestId`.

## 2. Logging

- **Motor:** `pino` (`lib/observability/logger.ts`), JSON por **stdout** → apto para
  Loki/Datadog/CloudWatch. Nivel con `LOG_LEVEL` (`info` en prod, `debug` en dev).
- **Eventos estructurados:** cada log lleva un campo `event` estable (p. ej.
  `payments.webhook.paid`, `guard.blocked`, `orders.get.idor`). Filtra por `event`.
- **Errores no controlados:** `src/instrumentation.ts` (`onRequestError`) los registra
  y, si hay un DSN de Sentry (del Control Center o de `SENTRY_DSN`), los envía a
  **Sentry** (`sentry.server.config.ts`; el edge, `sentry.edge.config.ts`, solo con
  `SENTRY_DSN`).

### 2.1 Sentry: activarlo desde el panel

**Lo normal:** HWE Control Center → **Servicios y privacidad → Monitorización de errores**
(campo `integrations.sentry_dsn`). Se pega el DSN que da Sentry en *Settings → Client Keys
(DSN)* y se guarda. No hace falta reconstruir ni redesplegar: el guardado revalida la config
del frontend como cualquier otro campo, y desde ahí empiezan a llegar a Sentry los errores
del navegador y del servidor Next. Vacío = apagado (también sin reiniciar).

- **Validación al guardar:** solo se guarda un DSN con forma
  `https://<clave>@<organización>.ingest.sentry.io/<proyecto>` (clave pública de 32
  caracteres hexadecimales, host `sentry.io` o un subdominio suyo, sin puerto, proyecto
  numérico). Un valor distinto no se guarda: se conserva el anterior y el panel avisa del
  motivo (en `wp hwe setup`, un `Warning`). El host se limita a `sentry.io` porque el túnel
  reenvía al host del DSN: aceptar cualquiera desde el panel abriría peticiones a la red
  interna. **Un Sentry autoalojado** se configura con `SENTRY_DSN` en el despliegue, que admite
  una forma tolerante: `http` o `https`, puerto, prefijo de ruta
  (`https://clave@sentry.example.com/sentry/2`) y una clave en cualquier formato. Una variable
  no vacía que ni así se pueda leer se ignora con un aviso único en el log
  (`sentry.env_dsn_invalid`, sin el valor).
- **Prioridad:** la variable de entorno manda. `SENTRY_DSN` (o `NEXT_PUBLIC_SENTRY_DSN`)
  en tiempo de ejecución sustituye al del panel en el servidor, el túnel y el navegador (el
  bloque de datos y el GET publican el DSN efectivo); `NEXT_PUBLIC_SENTRY_DSN` horneado en el build manda en
  el navegador.
- **Cómo llega al navegador:** por un canal de **núcleo**, independiente del layout de la instancia
  (`app/[locale]/` es de la instancia y no se actualiza). Dos vías:
  1. **Bloque de datos en el `<head>`** (optimización): el componente de núcleo
     `<SentryRuntimeConfig />` (`components/ui/sentry-runtime-config.tsx`) pinta
     `<script type="application/json" id="hwe-sentry-runtime">` con el DSN efectivo. **Se pinta siempre**,
     con `{"dsn":""}` si no hay DSN: así el navegador sabe que Sentry está apagado y no hace ninguna
     petición. El starter lo incluye; una instancia lo añade con una línea. Al ser un bloque de datos no
     se ejecuta y la CSP no cambia.
  2. **`GET /monitoring`** si la página no trae el bloque: devuelve solo `{"dsn": "…"}` (o `""`) con
     `Cache-Control: public, max-age=60`, sin cookies ni sesión. El cliente lo pide **una vez por carga de
     página** y solo en el camino diferido (al quedar inactivo el navegador o en la primera navegación),
     nunca en el arranque: no afecta al LCP. Si la respuesta no trae DSN, no se carga el SDK ni se hace
     ninguna otra petición.

  `instrumentation-client.ts` mira primero el bloque (y, si el `<head>` aún se está parseando, otra vez en
  `DOMContentLoaded`) y solo después recurre al GET.
- **Cómo llega al servidor (y al túnel y al GET):** una copia **en memoria** del DSN del
  CMS, como las credenciales de pago (`lib/payments/credentials.ts`). Se lee de
  `/wp-json/hwe/v1/config` sin Data Cache (2 s de timeout, una sola lectura en vuelo) al
  arrancar —en segundo plano: el arranque nunca espera a WordPress— y vale 5 minutos, el
  mismo ritmo que la caché de la config; pasado ese plazo se sirve y se refresca detrás.
  **Al guardar el Control Center**, `/api/revalidate` (tag `site-config`) la vacía y la
  relee en el acto: la siguiente petición al túnel o al GET ya ve el DSN nuevo y el SDK del
  servidor se activa o se apaga sin esperar a un error. No se usa la config ISR
  (`getSiteConfig`) porque su revalidación es stale-while-revalidate: la primera petición
  tras guardar vería el valor viejo, y una página servida desde caché ni siquiera la lee.
  Si WordPress falla se sigue con la última lectura buena y no se reintenta antes de un
  minuto. Aparece un DSN → `Sentry.init`; se vacía → los eventos se descartan desde ese
  momento. **Cambiar a otro proyecto** con el proceso en marcha: el
  navegador y el túnel siguen al nuevo al instante, pero el SDK de Node no admite cambiar
  de DSN en caliente, así que el servidor deja de enviar (evento
  `sentry.dsn_changed` en el log) hasta reiniciar el contenedor; no hay que reconstruir.
  El estado vive en `globalThis` porque Next empaqueta `instrumentation.ts` y las rutas por
  separado (`lib/observability/sentry-server-dsn.ts`).

### 2.2 Sentry en el navegador: carga diferida

- **Sin DSN no se carga nada:** ni el SDK en el JS inicial ni peticiones.
  `src/instrumentation-client.ts` solo importa `lib/observability/client-sentry.ts`, y el
  SDK (~178 kB gz) vive en un chunk aparte que solo se pide con DSN.
- **Carga diferida:** el SDK se importa cuando el navegador queda inactivo
  (`requestIdleCallback`, con tope de 3 s) y, si el usuario navega antes, en la
  primera transición del App Router (`onRouterTransitionStart`). Los errores de la
  ventana previa se guardan en un buffer (20) y se envían al inicializar. Lo que se
  pierde: lo ocurrido antes de que se ejecute el script de arranque de Next.
- **Session Replay es opt-in:** `NEXT_PUBLIC_SENTRY_REPLAY=true` (en el build). Por
  defecto no se registra `replayIntegration()`. No hay forma de activarlo desde el panel.
- **Trazas de rendimiento a 0** por defecto (solo errores). Se activan solo con
  `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` (build) o `SENTRY_TRACES_SAMPLE_RATE`
  (servidor), con un valor entre 0 y 1.

### 2.3 El túnel `/monitoring`

`GET /monitoring` es el canal del DSN (§2.1). Para los eventos, el navegador no habla con Sentry: envía los
*envelopes* a `POST /monitoring` (mismo origen, así
que `connect-src 'self'` basta y la CSP no cambia) y el servidor los reenvía
(`app/monitoring/route.ts`). Siempre existe, pero sin DSN el `POST` responde `204` y no reenvía nada.

- Solo acepta el cuerpo de un envelope (`text/plain`, que es como lo manda el SDK, o
  `application/x-sentry-envelope`); otro tipo → `415`.
- El DSN de la cabecera del envelope tiene que ser del **mismo host y proyecto** que el
  configurado; si no → `403`. No sirve de proxy abierto.
- Cuerpo de 512 KiB como máximo (`413`) y 60 envíos por IP y minuto (`429`; la IP solo se
  usa para contar, con el mismo Redis que el BFF).
- Reenvía solo a la ingesta del DSN configurado, con cabeceras construidas desde cero:
  **ni la IP del visitante (`X-Forwarded-For` y similares), ni cookies, ni
  `Authorization`**. No sigue redirecciones; devuelve el `429` de Sentry y oculta sus otros
  fallos tras un `502`.
- Está fuera del matcher de `proxy.ts` (sin i18n, sesión ni CSRF: es un endpoint de
  máquina).

### 2.4 Privacidad: qué se envía y qué no

Objetivo: que la monitorización **no necesite consentimiento de cookies** ni cambiar el aviso
de cookies de la instancia. Por eso Sentry **no** figura entre los servicios con
consentimiento de `lib/analytics/services.ts`: es monitorización técnica de errores,
necesaria para mantener el servicio, no analítica ni publicidad.

**Se envía:** el tipo y el mensaje del error (limpios), la traza de la pila, la ruta de la
página **sin parámetros**, el entorno y las migas técnicas previas al error (navegaciones,
peticiones y consola, también limpias). Como se quitan todas las cabeceras, tampoco viaja el
`User-Agent`: Sentry no sabrá el navegador del visitante salvo por la propia traza.

**No se envía** (lo garantiza el código, `lib/observability/sentry-privacy.ts`, en
`beforeSend`, `beforeSendTransaction` y `beforeBreadcrumb` de navegador, servidor y edge;
no depende de la configuración del proyecto en Sentry):

- usuario: ni id, ni correo, ni IP (`sendDefaultPii: false` y se borra `event.user`); el
  túnel tampoco reenvía la IP del visitante;
- cookies y **todas** las cabeceras de la petición;
- query string y fragmento de **cualquier** URL (la del evento, las de las migas, las de
  las peticiones y las de los marcos de la pila): las URLs de pedido y de pago llevan claves;
- correos, números de 7 o más dígitos seguidos (teléfonos, documentos), teléfonos con
  separadores habituales («300 123 4567», «(601) 555-1234», «+57 300-123-4567»; no fechas
  ISO, versiones ni ids de traza) y valores tipo token (`token=…`, `Bearer …`, JWT, claves de
  pedido `wc_order_…`, cadenas opacas largas) en mensajes, excepciones, etiquetas y datos
  extra se sustituyen por marcadores. Un teléfono o documento guardado como número en una
  clave con ese nombre (`phone`, `documento`…) también;
- nada sale sin limpiar por estar muy anidado: lo que pasa de 6 niveles se convierte a texto
  y se limpia como texto (o se redacta entero si no se puede).

**Sin cookies ni almacenamiento.** Revisado en el SDK instalado (`@sentry/*` 10.76): solo
escriben almacenamiento `browserTracingIntegration` con `linkPreviousTrace:
"session-storage"` (aquí se fija `"off"` de forma explícita), el transporte offline
(IndexedDB; no se usa) y Replay (`sessionStorage`; opt-in). Ninguno escribe cookies. Lo
fija `lib/observability/sentry-storage.test.ts`, que arranca el SDK real con trazas al 100 %
y comprueba que no hay escrituras (con un control que demuestra que las detectaría).

**Para la política de privacidad de la instancia** (texto orientativo, adáptalo):

> Para detectar y corregir fallos técnicos de la tienda usamos Sentry (Functional Software,
> Inc.), que actúa como encargado del tratamiento. Cuando se produce un error, se envía a
> Sentry un informe técnico (tipo de error, página donde ocurrió sin parámetros y los
> pasos técnicos previos). No incluye tu nombre, correo, teléfono ni dirección IP, no usa cookies ni
> almacena nada en tu navegador. La base es nuestro interés legítimo en mantener el
> servicio seguro y operativo. Sentry puede tratar estos datos fuera del Espacio Económico
> Europeo con las garantías de su acuerdo de tratamiento de datos.

Revisa con quien asesore a la instancia la región de datos del proyecto de Sentry (UE o
EE. UU.) y firma su DPA.

### 2.5 Source maps (opcional, al construir)

Con `SENTRY_ORG`, `SENTRY_PROJECT` y `SENTRY_AUTH_TOKEN` en el build, `next.config.mjs`
envuelve la config con `withSentryConfig`: sube los source maps y **los borra del build**
(`deleteSourcemapsAfterUpload`) para no servirlos en público. Sin las tres, el build es el
mismo y no avisa. Llegan como build args opcionales (`frontend/Dockerfile`,
`docker-compose.prod.yml`). **El token es un secreto:** solo en el `.env` del servidor de
build; en el Dockerfile es un `ARG` sin `ENV` (no queda en la imagen final), y nunca va en
el Control Center ni en el bundle. El CD de GitHub no lo pasa: añadirlo como build arg lo
expondría en los metadatos del build; si lo necesitas, usa un secreto de BuildKit.

## 3. Eventos que merecen alerta

| Evento (`event`) | HTTP | Significado | Acción sugerida |
|------------------|------|-------------|-----------------|
| `payments.webhook.mismatch` | 422 | Importe/moneda no casan con el pedido | **Páginar.** Posible fraude/config errónea; no marcar pagado a mano. |
| `payments.webhook.invalid` | 401 | Firma de webhook inválida (picos) | Investigar origen; revisar `*_SECRET` de la pasarela. |
| `orders.get.idor`, `payments.create.idor_attempt` | 404 | Intento de acceder a recurso ajeno | **Páginar si hay patrón.** Posible abuso/credenciales robadas. |
| `checkout.link_owner_failed` | — | Pedido creado sin ligar a cliente | Conciliar `customer_id` del pedido; revisar conectividad wc/v3. |
| `guard.blocked` (`reason: rate_limit`) | 429 | Rate-limit disparado (picos) | ¿Ataque o cliente legítimo? Ajustar límite o bloquear IP en Caddy. |
| `guard.blocked` (`reason: csrf`/`origin`) | 403 | Escrituras rechazadas (picos) | Posible CSRF/scraping; revisar `ALLOWED_ORIGIN`. |
| `health.check` con `status: degraded` | 200/503 | Dependencia caída (Redis/WP) | Restaurar la dependencia; el sitio degrada con elegancia. |
| Arranque abortado (guard de secretos) | — | Boot con secretos por defecto/cortos | Corregir `.env`; ver `docs/GO-LIVE.md`. |

> Umbrales orientativos: paginar `payments.webhook.mismatch` y patrones de `*.idor`
> de inmediato; alertar por **tasa** (p. ej. >X/min) en 401/403/429.

## 4. Sondas y métricas

- **Liveness:** `GET /api/health/live` (no toca dependencias).
- **Readiness:** `GET /api/health?ready=1` (503 si Redis/WP caídos) — úsalo en el
  balanceador. `GET /api/health` (sin flag) responde 200 con el detalle.
- **Métricas formales** (OpenTelemetry/Prometheus) **no** vienen incluidas; es el
  siguiente paso natural si necesitas histogramas de latencia/throughput. Mientras
  tanto, usa un check sintético externo contra `/api/health?ready=1`.

## 5. Retención de logs y datos personales (PII)

**Qué se registra** (contexto acotado, nunca cuerpos completos):
- `event`, `requestId`, rutas (`path`), códigos de estado, `userId` (id numérico
  interno de WordPress, **pseudónimo**), `orderId`, e **IP** (solo para rate-limit
  y diagnóstico de abuso), mensajes de error acotados.

**Qué NO se registra:**
- Contraseñas, tokens (JWT/CSRF), cookies, cabeceras `Authorization`: **redactados**
  por pino (`redact`). No se registran emails ni datos de tarjeta (los pagos los
  maneja la pasarela; la plantilla nunca ve la tarjeta).

**Política recomendada** (ajústala a tu jurisdicción — RGPD / Habeas Data):
- **Logs de aplicación:** 30–90 días. **Eventos de seguridad** (`*.idor`, `guard.blocked`,
  webhooks inválidos): 180 días–1 año.
- La **IP** es dato personal: limita el acceso a los logs, no los expongas
  públicamente y aplica la retención mínima necesaria.
- Si un usuario ejerce su derecho de supresión, recuerda que `userId` es pseudónimo;
  documenta cómo correlacionarlo y purgarlo de los agregadores si procede.
- Define **responsable** del acceso a logs y revísalo periódicamente.

> Estos valores son un punto de partida razonable, no asesoramiento legal.
