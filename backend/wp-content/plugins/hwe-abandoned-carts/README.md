# HWE Abandoned Carts (módulo `abandoned-carts`)

Registro propio de los carritos de la tienda, para saber cuántos no acaban en compra y en qué paso
se pierden. Solo mide: no contacta con nadie.

## Qué hace

| Pieza | Detalle |
|---|---|
| Tabla `{prefijo}hwe_carts` | Una fila por **intento** de compra: actividad, checkout, pedido, compra, dispositivo, origen y totales. Fechas en UTC. |
| Tabla `{prefijo}hwe_cart_items` | La última instantánea con productos: una fila por producto y variación. |
| Meta de pedido `_hwe_cart_id` | Une el pedido con su intento. |
| Control Center → Carritos abandonados | Horas sin actividad para darlo por abandonado (24; 1–168) y meses que se conserva el registro (24; 0 = siempre). No públicos. |
| WooCommerce → Carritos abandonados | El panel: tasa, embudo, semanas, productos, grupos, origen y tiempo hasta el pedido. Capacidad `manage_woocommerce`. |
| Tiendas por host | Cada fila guarda su tienda (`scope`, `hwe_request_scope()`); con más de una, el panel tiene selector. |
| Purga diaria (`hwe_abandoned_carts_purge`) | Borra por lotes lo que supera los meses de conservación. |
| Privacidad de WordPress | Al borrar la cuenta o atender una supresión se corta el vínculo con la persona; los totales se conservan. |

## Reglas

- **Solo cuentan las escrituras de la Store API** (`cart/*`, `checkout`). Una lectura no escribe
  nunca, salvo el `GET /cart` del BFF que lleva `X-HWE-Cart-Event`.
- **Medir no puede romper una compra**: cada punto de entrada pasa por `Guard::run()`, que anota el
  fallo en el log y sigue. La escritura normal va en `shutdown`, después de que WooCommerce guarde
  la sesión.
- **Una sola fila abierta por carrito**: lo garantiza el índice único `open_key`. La fila se cierra
  al pagarse, al excluirse, al quedar su pedido «En espera» o tras 30 días sin actividad.
- **Un pedido sin pagar no cierra la fila**: un pago fallido y su reintento son el mismo intento. La
  excepción es «En espera» (se cobra a mano): el cliente ya terminó, y su siguiente carrito es otro.
- **La compra es un pedido en un estado pagado** (`wc_get_is_paid_statuses()`). Cancelarlo o
  devolverlo después no la deshace.
- **Exclusiones**: `login` (el carrito de invitado que se descarta al iniciar sesión) y `duplicate`
  (el mismo comprador, por correo de facturación, pagó en la misma tienda desde otro dispositivo en
  los 7 días siguientes). Si una fila excluida acaba pagándose, deja de estarlo.
- No se registran los carritos de quien puede `manage_woocommerce`, los que deje fuera la instancia ni
  los de una tienda por host sin medición. En una tienda, sin `X-HWE-Cart-Measured` no se anota nada.

## Resultado de un intento

`HWE_Abandoned_Carts_Outcome` es la **única** definición: excluido, recuperado, comprado, en espera
de pago, abandonado o activo, en ese orden. `of()` la aplica a una fila y `sql()` es la misma regla
para agregar en la base de datos: si cambia una, cambia la otra (un test las compara).
Se calcula al leer, así que cambiar el umbral recalcula también el pasado.
Tasa = abandonados / (abandonados + comprados + recuperados), solo con los carritos empezados hace al
menos el umbral.

## Panel

`Metrics` hace las consultas (agregadas en SQL y acotadas por `created_at`) y `Panel` las pinta.

- El periodo va por la fecha de **inicio** del carrito. Días y semanas empiezan a medianoche en la
  zona del sitio; la semana, en el día de Ajustes → Generales.
- **Corte**: la tasa y todo lo que sale de ella (embudo, valor, semanas, productos, grupos, origen,
  tiempos y periodo anterior) dejan fuera los carritos empezados hace menos del umbral, compraran o
  no: son «recientes». Una compra se conoce al momento y un abandono no; sin el corte, la tasa de los
  últimos días saldría baja. Es cosa de `Metrics`: `Outcome` no lo aplica.
- El embudo reparte el total de la tasa: no abrieron el checkout + no crearon el pedido + no lo
  pagaron + pagaron.
- El periodo anterior solo se compara si el registro lo cubre entero.
- La evolución enseña hasta 12 semanas, sea cual sea el periodo.
- La apertura del checkout llega con `X-HWE-Cart-Event: checkout`. Si el frontend no la envía,
  «abrieron el checkout» solo cuenta a quien creó el pedido.

## Cabeceras que acepta (Store API)

| Cabecera | Valor |
|---|---|
| `X-HWE-Cart-Device` | `mobile` \| `desktop` |
| `X-HWE-Cart-Source` | `tipo;fuente;medio;campaña`, cada parte con `encodeURIComponent`, máximo 100 caracteres. Una parte con `@` se ignora (puede ser un correo). |
| `X-HWE-Cart-Event` | `checkout` \| `discarded`, en un `GET /cart` propio |
| `X-HWE-Cart-Measured` | `1`: la tienda por host de la petición puede medir. La principal no la necesita. |

Las envía el BFF (`docs/FRONTEND_CONNECT.md`, «Registro de carritos»); el origen, solo si la
instancia declara `cartSource`. Lo inválido se ignora. Sin cabeceras el registro funciona igual, sin dispositivo ni origen.

## Hooks para la instancia

| Filtro | Para qué |
|---|---|
| `hwe_abandoned_carts_track` | `( bool $track, int $userId, string $scope )`: dejar carritos fuera. Solo quita. |
| `hwe_abandoned_carts_awaiting_statuses` | Estados propios de «pedido hecho, falta cobrarlo», además de `on-hold`. |
| `hwe_abandoned_carts_source_types` | Nombres de los tipos de origen que devuelve `cartSource`. |

Firmas y criterio: `docs/PLUGIN_DEVELOPMENT.md`, «Hooks estables del módulo `abandoned-carts`».

## Pruebas

`backend/tests/Unit/AbandonedCarts/` (PHPUnit + Brain Monkey, `$wpdb` simulado en memoria).

`MetricsDatabaseTest` ejecuta las consultas del panel en una base real y las compara con el recuento
fila a fila. Se salta salvo que `HWE_TEST_MYSQL_SOCKET` apunte al socket de una MariaDB o MySQL
**desechable** (root sin contraseña): borra y crea tablas en `hwe_metrics_test`.
