<?php
/**
 * Plugin Name: HWE — Acceso por concesión (tiendas por host)
 * Description: Un producto, una categoría o una tienda entera puede exigir «sesión iniciada» o
 *              «sesión y concesión aprobada» para verse. Lo que el visitante no puede ver es
 *              OCULTO en todas las vías (listados, lecturas sueltas, búsqueda, reseñas, medios,
 *              oEmbed, feeds, banners, más vendidos) y no se puede comprar. Sin ningún requisito
 *              configurado, nada cambia.
 * Author:      Sergio Jauregui
 * Version:     1.0.0
 *
 * MODELO
 * ------
 * - Requisito: `session` (sesión iniciada) o `grant` (sesión y concesión APROBADA del ámbito del
 *   producto). Se declara por tienda (opción `hwe_access_scopes`, pantalla «Accesos»), por
 *   producto o por categoría (meta `_hwe_access`). Gana el más exigente. Un rango de membresía
 *   NO da la concesión, ni la concesión da un rango: son independientes y, si el catálogo
 *   exclusivo de `memberships` también restringe el producto, hacen falta los dos.
 * - Concesión: solicitud → pendiente → aprobada, rechazada o revocada, con fecha, autor y motivo
 *   (tabla `{prefix}hwe_access_grants`). Aprobación manual o automática según la tienda.
 * - Visibilidad: OCULTO. Sin acceso, el producto no existe para ese visitante.
 *
 * El usuario es el de la petición (el BFF manda su JWT); el ámbito, `hwe_request_scope()`. El
 * panel, WP-CLI y cron lo ven todo.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/hwe-scope.php';
require_once __DIR__ . '/hwe-access/grants.php';
require_once __DIR__ . '/hwe-access/visibility.php';
require_once __DIR__ . '/hwe-access/rest.php';
require_once __DIR__ . '/hwe-access/admin.php';
require_once __DIR__ . '/hwe-access/privacy.php';
require_once __DIR__ . '/hwe-access/uploads.php';
