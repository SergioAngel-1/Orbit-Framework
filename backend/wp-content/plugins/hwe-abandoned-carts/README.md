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
  (el mismo comprador, por correo de facturación, pagó en otro dispositivo en los 7 días
  siguientes). Si una fila excluida acaba pagándose, deja de estarlo.
- No se registran los carritos de quien puede `manage_woocommerce`.

## Resultado de un intento

`HWE_Abandoned_Carts_Outcome::of( $fila, $ahora, $umbral )` es la **única** definición: excluido,
recuperado, comprado, en espera de pago, abandonado o activo, en ese orden. Se calcula al leer, así
que cambiar el umbral recalcula también el pasado.
Tasa = abandonados / (abandonados + comprados + recuperados).

## Cabeceras que acepta (Store API)

| Cabecera | Valor |
|---|---|
| `X-HWE-Cart-Device` | `mobile` \| `desktop` |
| `X-HWE-Cart-Source` | `tipo;fuente;medio;campaña`, cada parte con `encodeURIComponent`, máximo 100 caracteres. Una parte con `@` se ignora (puede ser un correo). |
| `X-HWE-Cart-Event` | `checkout` \| `discarded`, en un `GET /cart` propio |

Lo inválido se ignora. Sin cabeceras el registro funciona igual, sin dispositivo ni origen.

## Pruebas

`backend/tests/Unit/AbandonedCarts/` (PHPUnit + Brain Monkey, `$wpdb` simulado en memoria).
