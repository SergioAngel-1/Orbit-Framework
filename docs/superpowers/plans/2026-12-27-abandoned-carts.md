# Carritos abandonados — plan

> Para agentes: un implementador por fase, revisión al cierre de cada una. El plan no lleva código:
> dice qué lograr, dónde, cómo se acepta y con qué se comprueba. El spec manda.

**Objetivo:** módulo `abandoned-carts` con registro propio y panel de métricas.
**Spec:** `docs/superpowers/specs/2026-12-27-abandoned-carts-design.md`
**Pila:** PHP 8 / WooCommerce (Store API), Next.js (BFF), PHPUnit + Brain Monkey, Vitest.

## Reglas globales

- Sin dependencias nuevas. Comentarios, docs y UI en español; código en inglés.
- Nombres exactos de tablas, columnas, cabeceras, meta y valores: los del spec.
- Repo público: ningún nombre ni cifra de una instancia. Comprobar con `.github/scripts/check-anti-instance.sh`.
- Un commit por tema, con el estilo del repo. Sin push, sin merge, sin subir versión de release.
- Tests primero en las reglas de negocio. Por tarea, solo los tests del código tocado.

## Casos que muerden (cada uno con su test en la fase indicada)

1. Dos peticiones simultáneas del mismo carrito no crean dos filas abiertas (F1).
2. WooCommerce vacía el carrito al crear el pedido: la instantánea se conserva y no hay `emptied_at` (F1).
3. Pago fallido y segundo intento: una sola fila, comprada (F1).
4. Webhook de pago repetido, o de un pedido sin `_hwe_cart_id`: sin efecto (F1).
5. La base de datos falla al registrar: el carrito responde igual (F1).

## Fase 1 — Registro y reglas (backend)

**Dónde:** `backend/wp-content/plugins/hwe-abandoned-carts/`, tests en `backend/tests/Unit/AbandonedCarts/`,
alta del módulo en el Control Center y en todos los sitios que enumeran módulos (buscar `consent-log` y
`loyalty`: `.gitignore`, compose, `phpunit.xml.dist`, `Modules::CORE_IDS`, `ModulePanel`, tests…).

- [ ] Instalación y versión del esquema de las dos tablas; baja limpia según el patrón de los módulos.
- [ ] Grabador: hooks de mutación que solo marcan, y una única escritura al final de la petición.
- [ ] Eventos `checkout` y `discarded`, dispositivo y origen desde las cabeceras.
- [ ] Pedido, compra, duplicado por correo (compatible con HPOS) y cierre a los 30 días.
- [ ] Resultado de una fila como función pura (fila, ahora, umbral), con un test por rama y por borde del umbral.
- [ ] Ajustes, purga por lotes y privacidad (eraser y borrado de cuenta).

**Acepta si:** cada regla del spec tiene un test que falla sin ella; una lectura del carrito no escribe;
`php -l` limpio; `composer test` en verde.

## Fase 2 — Métricas y panel (backend)

**Dónde:** mismo plugin (`Metrics` separado de la pantalla) y sus tests.

- [ ] Consultas agregadas para cada bloque del spec con periodo, umbral y zona horaria.
- [ ] La clasificación en SQL y la función pura dan lo mismo: un test recorre las mismas filas por las dos.
- [ ] Pantalla con los seis bloques, estado vacío, y uso correcto con teclado, lector y móvil.
- [ ] README técnico y MANUAL para quien edita: qué significa cada cifra y qué no cuenta.

**Acepta si:** el embudo y la tasa cuadran entre sí; ningún porcentaje divide por cero ni aparece sin su
base; toda salida va escapada y todo SQL preparado; `composer test` en verde.

## Fase 3 — BFF, contrato y prueba en vivo

**Dónde:** `frontend/src/lib/woocommerce/` (cabeceras en `store-client`, señal del carrito),
`frontend/src/app/api/store/checkout/started/route.ts`, `cart-session.ts`, el checkout heredado, `contract/`, `docs/`.

- [ ] Las mutaciones del carrito y el checkout envían `X-HWE-Cart-Device`; el user-agent no se reenvía.
- [ ] `POST /api/store/checkout/started`: `guardMutation`, `requireModule`, 204; sin carrito no llama a WordPress.
      Lo invoca el formulario donde ya se emite `begin_checkout`, una vez por visita y sin bloquear.
- [ ] Al iniciar sesión, el token de invitado sustituido se marca `discarded` en `after()`; un fallo no afecta al login.
- [ ] Con el módulo apagado no se envía ninguna señal.
- [ ] Contrato OpenAPI regenerado, `FRONTEND_CONNECT`, `CONFIGURATION`, `SECURITY`, `UPGRADE`, `AGENTS`, `CHANGELOG` `[Sin publicar]`.
- [ ] Prueba en vivo en una pila AISLADA (otro `HWE_CONTAINER_PREFIX`/`COMPOSE_PROJECT_NAME` y puertos): añadir,
      vaciar, checkout, pedido, pago, login con carrito de invitado; comprobar filas y panel. Borrar solo esa pila.

**Acepta si:** `type-check`, `lint`, `format:check`, `i18n:check`, `test`, `next build`, `composer test` y la
puerta anti-instancia en verde; la prueba en vivo se informa con sus filas reales.

## Fase 4 — Porte a la instancia

En el repo de la instancia, rama propia. Mismo comportamiento con sus diferencias: se carga como
mu-plugin (sin activación manual), sin sistema de módulos, y la cabecera de origen sale de su cookie de atribución ya
existente. Verificación completa del frontend y de las dos imágenes. Sin desplegar.
