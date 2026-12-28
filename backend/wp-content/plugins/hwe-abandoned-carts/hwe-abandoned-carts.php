<?php
/**
 * Plugin Name: HWE Abandoned Carts
 * Description: Registro propio de los carritos de la tienda para conocer la tasa real de
 *              abandono: qué carritos se abren, llegan al checkout, crean pedido y se pagan.
 * Author:      Sergio Jauregui
 * Version:     1.0.0
 * Requires PHP: 8.0
 * Requires Plugins: woocommerce
 * Text Domain: hwe
 *
 * Es un MÓDULO del framework (`abandoned-carts`). Escucha los hooks de WooCommerce durante las
 * peticiones de la Store API que hace el BFF y guarda una fila por intento de compra. No
 * contacta con nadie ni guarda correo, nombre, IP o user-agent.
 *
 * Reparto de `includes/`:
 *  · `Guard`: ningún fallo del módulo sale de él (ni excepción ni aviso de SQL en la respuesta).
 *  · `Settings`, `Schema`: ajustes del Control Center y tablas.
 *  · `Signals`: las cabeceras `X-HWE-Cart-*` del BFF, validadas.
 *  · `Activity`, `Store`: una actividad del carrito y su escritura en base de datos.
 *  · `Recorder`: marca durante la petición y escribe UNA vez, en `shutdown`.
 *  · `Orders`: pedido creado, cambios de estado, compra y duplicados.
 *  · `Outcome`: el resultado de una fila, función pura (la fuente de verdad de la tasa).
 *  · `Metrics`, `Panel`: las cifras (consultas agregadas) y su pantalla en WooCommerce.
 *  · `Retention`, `Privacy`: purga diaria y corte del vínculo con la persona.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/includes/Guard.php';
require_once __DIR__ . '/includes/Settings.php';
require_once __DIR__ . '/includes/Schema.php';
require_once __DIR__ . '/includes/Outcome.php';
require_once __DIR__ . '/includes/Signals.php';
require_once __DIR__ . '/includes/Activity.php';
require_once __DIR__ . '/includes/Store.php';
require_once __DIR__ . '/includes/Recorder.php';
require_once __DIR__ . '/includes/Orders.php';
require_once __DIR__ . '/includes/Metrics.php';
require_once __DIR__ . '/includes/Panel.php';
require_once __DIR__ . '/includes/Retention.php';
require_once __DIR__ . '/includes/Privacy.php';

final class HWE_Abandoned_Carts {

	/** Se engancha a `plugins_loaded` con prioridad tardía: WooCommerce ya cargó, o no está. */
	public static function boot(): void {
		if ( ! class_exists( 'WooCommerce' ) ) {
			error_log( '[hwe] abandoned-carts: WooCommerce no está activo; el módulo no se arranca.' );
			return;
		}

		HWE_Abandoned_Carts_Settings::register();
		HWE_Abandoned_Carts_Schema::register();
		HWE_Abandoned_Carts_Recorder::register();
		HWE_Abandoned_Carts_Orders::register();
		HWE_Abandoned_Carts_Panel::register();
		HWE_Abandoned_Carts_Retention::register();
		HWE_Abandoned_Carts_Privacy::register();
	}
}

add_action( 'plugins_loaded', array( 'HWE_Abandoned_Carts', 'boot' ), 20 );

// Al desactivar se retira la tarea diaria; las tablas se conservan, como en los demás módulos.
if ( function_exists( 'register_deactivation_hook' ) ) {
	register_deactivation_hook( __FILE__, array( 'HWE_Abandoned_Carts_Retention', 'unschedule' ) );
}
