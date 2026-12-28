# Carritos abandonados — diseño

## Intención

Saber el porcentaje REAL de carritos que no acaban en compra y dónde se pierden. Es un panel de
métricas en wp-admin. Las analíticas de terceros no sirven como fuente: dan totales, dependen del
consentimiento y del navegador, y pierden compras que se confirman por webhook.

**Objetivos:** tasa de abandono exacta desde la activación; embudo carrito → checkout → pedido →
pagado; productos, valor, evolución, dispositivo, invitado/cuenta, cupón, origen y tiempo hasta comprar.

**Fuera de alcance:** contactar al cliente, recuperar el carrito por enlace, listar personas, exportar,
reconstruir carritos anteriores a la activación.

**Sería un fracaso:** que un fallo del módulo rompa o frene el carrito o el pago; que guarde correo,
nombre, IP o user-agent; que la tasa cuente como abandono algo que se compró.

## Enfoques considerados

1. **Registro propio en WordPress (elegido).** Exacto, no depende de cookies de medición y permite cruces.
2. Leer GA4 desde el panel: tiene historial, pero infracuenta las compras e infla el abandono.
3. Contadores anónimos en Redis: ligeros, pero sin productos, tiempos ni cruces.

## Dónde se registra

Módulo opcional `abandoned-carts` (plugin `hwe-abandoned-carts`). Escucha los hooks de WooCommerce
durante las peticiones de la Store API: el BFF no hace peticiones extra por cada cambio del carrito.
Las lecturas del carrito no escriben nada. El BFF aporta solo lo que WordPress no ve, en cabeceras:

| Cabecera | Valores | Cuándo |
|---|---|---|
| `X-HWE-Cart-Device` | `mobile` \| `desktop` | mutaciones del carrito y checkout |
| `X-HWE-Cart-Source` | `tipo;fuente;medio;campaña`, cada parte con `encodeURIComponent` | igual, solo si la instancia tiene una atribución consentida |
| `X-HWE-Cart-Event` | `checkout` \| `discarded` | en un `GET /cart` propio |
| `X-HWE-Cart-Measured` | `1` | en una tienda por host con medición; sin ella, esa tienda no se registra |

Las cabeceras se validan contra lista o longitud (100 por parte); lo inválido se ignora.

## Modelo

`{prefix}hwe_carts`, una fila por **intento de compra**:
`id`, `scope` (tienda por host; '' = la principal), `cart_key` (HMAC-SHA256 con `wp_salt` del id de la sesión de WooCommerce), `open_key` (igual a
`cart_key` mientras está abierta, NULL al cerrarse; índice ÚNICO), `created_at`, `last_activity_at`,
`max_gap` (segundos), `checkout_at`, `order_at`, `order_id`, `order_status`, `purchased_at`,
`emptied_at`, `excluded` (NULL | `login` | `duplicate`), `is_customer`, `device`, `source_type`,
`source`, `medium`, `campaign`, `has_coupon`, `items_count`, `value`, `currency`. Fechas en UTC.

`{prefix}hwe_cart_items`: `cart_id`, `product_id`, `variation_id`, `quantity`, `total`.

## Reglas

- **Actividad** = añadir, quitar, cambiar cantidad, cupón, iniciar checkout, crear pedido. Cada una
  actualiza `last_activity_at` y `max_gap = max(max_gap, ahora − actividad anterior)`.
- **Instantánea:** líneas, valor (productos tras descuentos, con impuestos, sin envío) y cupón se
  reescriben una vez por petición. Un carrito que se vacía conserva la ÚLTIMA instantánea con productos
  y anota `emptied_at`; añadir de nuevo lo limpia. El vaciado que hace WooCommerce al crear el pedido
  no es un vaciado del cliente.
- **Apertura:** con la primera actividad con productos, si no hay fila abierta. Un `checkout` sin fila
  y con productos también la abre. Con más de 30 días sin actividad se cierra y se abre otra.
- **Pedido:** al procesar el checkout se guarda `order_id` en la fila y el id de la fila en la meta
  `_hwe_cart_id` del pedido; si faltaba `checkout_at`, se rellena. Se escribe en el acto, no al final de
  la petición: WooCommerce vacía el carrito y puede cambiar el estado del pedido antes de terminar. La
  fila SIGUE abierta con el pedido `pending`, `failed` o `cancelled`: un pago fallido seguido de otro
  intento es el mismo intento de compra. `order_status` sigue al último pedido.
- **Pedido en espera:** cuando el último pedido pasa a `on-hold` (se cobra a mano), la fila se cierra
  sin comprarse ni excluirse. La siguiente actividad abre otra fila y el pago posterior marca la
  compra de la suya por `_hwe_cart_id`.
- **Compra:** cuando un pedido con `_hwe_cart_id` llega a un estado pagado de WooCommerce
  (`wc_get_is_paid_statuses()`) se fija `purchased_at` y se cierra. Es idempotente. Una cancelación o
  devolución posterior no la deshace.
- **Otro dispositivo:** al comprar, otra fila sin compra cuyo último pedido tenga el mismo correo de
  facturación, sea de la misma tienda y de los 7 días anteriores queda `excluded = duplicate`. El correo se consulta en los
  pedidos; no se copia.
- **Inicio de sesión:** el carrito de invitado con productos que el BFF descarta queda `excluded = login` (solo para
  sesiones de invitado; en otra, el evento se ignora).
- **Exclusión:** una fila excluida se cierra, para que el siguiente carrito de ese dispositivo no la
  herede. Si acaba pagándose, deja de estar excluida: es una compra.
- No se registran los carritos de quien puede `manage_woocommerce`.

**Resultado de una fila** (primera que se cumpla), con umbral `U` = 24 h por defecto:
`excluded` → excluida · `purchased_at` y `max_gap ≥ U` → **recuperado** · `purchased_at` → **comprado** ·
`order_status = on-hold` → en espera de pago · `ahora − last_activity_at ≥ U` → **abandonado** · si no, activo.

**Tasa = abandonados / (abandonados + comprados + recuperados).** Activos, en espera y excluidos no
entran; el panel los enseña aparte. **Solo entran los carritos con `created_at ≤ ahora − U`**, en la
tasa y en todo lo que sale de ella: una compra se conoce al momento y un abandono tarda `U`, así que
sin ese corte los últimos días darían una tasa baja. Los posteriores son «recientes», compraran o no.
El corte es de las métricas; el resultado de la fila no cambia. Se calcula al leer: cambiar `U` recalcula también el pasado.

## Ajustes (Control Center, no públicos)

«Horas sin actividad para darlo por abandonado» (24; 1–168) y «Meses que se conserva el registro»
(24; 0 = siempre). La purga diaria va por lotes.

## Panel: WooCommerce → Carritos abandonados

Capacidad `manage_woocommerce`. Periodo 7, 30 o 90 días por fecha de INICIO del carrito, en la zona del sitio.

1. Tasa de abandono con diferencia en puntos frente al periodo anterior, abandonados sobre el total,
   valor abandonado, vaciados y recuperados.
2. Embudo con los carritos que entran en la tasa y el porcentaje que se pierde en cada paso.
3. Evolución semanal de la tasa.
4. Productos más abandonados (10): carritos, unidades, valor.
5. Tasa por dispositivo, invitado/cuenta, con/sin cupón y origen. El origen se oculta sin datos e
   indica que solo cubre a quien aceptó las cookies.
6. Tiempo hasta crear el pedido, de los comprados: mediana y reparto (< 1 h, 1–24 h, > 24 h).
7. Carritos que no entran en la tasa: recientes, activos, en espera, descartados al iniciar sesión y
   duplicados.

Los bloques van en ese orden de lectura: una columna y, si el contenido tiene ancho (ventana de unos
1200 px), dos.

Cada porcentaje lleva su base («12 de 40»). Sin datos: un texto que explica que se cuenta desde la
activación, con su fecha. Si hay varias monedas, los importes van por moneda. Sin librerías de
gráficos: HTML y CSS, accesible como texto.

## Robustez y privacidad

- Todo registro va protegido: un error se anota en el log y la respuesta del carrito no cambia.
- Coste: una escritura agrupada al final de cada mutación; ninguna en las lecturas.
- Datos seudónimos: sin correo, nombre, IP ni user-agent. Al borrar una cuenta o atender una supresión
  se corta el vínculo de sus filas (clave aleatoria, sin `order_id`); los totales se conservan.

## A criterio de quien implementa

Nombres de clases, índices adicionales, textos menores y reparto de ficheros, siguiendo los módulos
`hwe-consent-log` y `hwe-loyalty`.
