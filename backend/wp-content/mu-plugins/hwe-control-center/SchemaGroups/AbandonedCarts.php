<?php

namespace HWE\ControlCenter\SchemaGroups;

/**
 * Esquema del núcleo: carritos abandonados, grupo reservado al módulo `abandoned-carts`.
 *
 * Trait de `HWE\ControlCenter\Schema`: el árbol de configuración se reparte por tema para que
 * cada archivo se lea de una vez. `Schema::core()` los junta en el orden de las pestañas.
 */
trait AbandonedCarts {

    /**
     * @return array<string,array>
     */
    private static function abandonedCartsGroups(): array {
        return [

            /* ------------------------------------------------------------------ */
            /* CARRITOS ABANDONADOS                                                */
            /* ------------------------------------------------------------------ */
            // Grupo RESERVADO al módulo `abandoned-carts`: sin él no hay nada que configurar y la
            // pestaña no se pinta. El módulo añade aquí sus ajustes con
            // `hwe_control_center_schema` (no van en `instance`: una clave raíz ajena al
            // núcleo se descarta).
            'abandoned_carts' => [
                'type'     => 'group',
                'label'    => 'Carritos abandonados',
                'children' => [],
            ],

        ];
    }
}
