# Carritos abandonados — manual del equipo

Este módulo anota los carritos de la tienda para saber cuántos no terminan en compra. Empieza a
contar **desde que se enciende**: no puede recuperar lo anterior.

## Dónde verlo

**WooCommerce → Carritos abandonados.** Elige 7, 30 o 90 días arriba. Cuentan los carritos que
**empezaron** en ese periodo, salvo los de las últimas horas: hasta que pasa el tiempo fijado para dar
un carrito por abandonado (24 h por defecto) no entra en ninguna cifra, aunque ya haya comprado. Así
las compras de hoy no hacen que la tasa parezca mejor de lo que es.

Si tienes varias tiendas, cada una en su dirección, debajo del periodo puedes elegir una o verlas todas.

| Bloque | Qué te dice |
|---|---|
| Tasa de abandono | De los carritos que ya terminaron, cuántos no acabaron en compra. Debajo, la diferencia en puntos con el periodo anterior. |
| Valor abandonado | Lo que sumaban los productos de esos carritos, con descuentos e impuestos y sin envío. No es dinero perdido seguro: hay quien solo mira. |
| Vaciados por el cliente | Carritos abandonados que la persona dejó sin productos. |
| Recuperados | Compras hechas tras una pausa larga. Cuentan como compra. |
| En qué paso se pierden | Cuántos abren el checkout, crean el pedido y pagan, y cuántos se quedan en cada paso. |
| Evolución por semanas | La tasa de cada semana, hasta 12. |
| Productos más abandonados | Los 10 que están en más carritos abandonados. «Producto #123» es uno que ya se borró de la tienda. |
| Quién abandona más | La tasa según dispositivo, cliente con cuenta o invitado, y uso de cupón. |
| De dónde venían | La tasa por origen de la visita. Solo cubre a quien aceptó las cookies, así que no representa a toda la tienda. |
| Cuánto tardan en hacer el pedido | El tiempo desde el primer producto hasta el pedido, de quienes compraron. |

**La semana en curso está incompleta.** Todavía faltan días y carritos por contar, y con pocos la tasa
se mueve mucho. Compara semanas ya cerradas.

**Con pocos carritos, el porcentaje engaña.** Mira siempre la base: «1 de 2» es un 50 %, pero no dice nada.

## Carritos que no entran en la tasa

- **Recientes**: empezaron hace menos de las horas fijadas. Entrarán en la tasa cuando las cumplan. Si
  buscas una compra de hoy, está aquí.
- **Activos**: empezaron antes, pero siguen con movimiento. Todavía pueden acabar en compra.
- **En espera de pago**: pedido hecho que se cobra a mano (por ejemplo, transferencia).
- **Descartados al iniciar sesión**: alguien llenó el carrito como invitado y lo perdió al entrar en
  su cuenta. **Vigila este número**: si es alto en comparación con los demás, pedir sesión a mitad de
  la compra te está costando carritos. Valora permitir la compra como invitado o invitar a entrar
  antes de comprar.
- **Duplicados**: la misma persona dejó un pedido sin pagar en un dispositivo y compró desde otro.

## Qué puedes ajustar

**HWE Control Center → Carritos abandonados:**

- **Horas sin actividad para darlo por abandonado** (24 por defecto). Un carrito sin compra y sin
  movimiento durante ese tiempo cuenta como abandonado. Si lo cambias, los periodos pasados se
  recalculan con el valor nuevo.
- **Meses que se conserva el registro** (24 por defecto; 0 = siempre).

## Qué cuenta y qué no

- Un pedido creado pero **sin pagar** sigue siendo un carrito sin compra. Si queda «En espera»
  (por ejemplo, un pago por transferencia), se cuenta aparte.
- Si alguien paga después de haberlo dejado más tiempo del fijado, cuenta como **recuperado**.
- No se cuentan tus propias pruebas con una cuenta de administración, ni dos veces a quien deja el
  carrito en el móvil y compra desde el ordenador con el mismo correo en menos de una semana.

## Datos personales

No se guarda nombre, correo, dirección IP ni navegador. Si una persona pide borrar sus datos o se
elimina su cuenta, sus carritos dejan de estar unidos a ella y solo quedan los totales.
