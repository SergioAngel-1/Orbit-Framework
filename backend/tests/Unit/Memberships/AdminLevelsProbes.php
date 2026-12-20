<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Memberships;

// Tipos de beneficio de prueba de AdminLevelsTest. Heredan de `HWE_Memberships_Benefit`, así
// que el test carga este fichero en setUp(), DESPUÉS de cargar la clase base con loadOwnFile():
// con el módulo `memberships` fuera del disco el test se salta en vez de romper la carga del
// fichero (tests/Modules.php).

/** Tipo de beneficio de prueba con todos los tipos de campo del contrato. */
final class AdminProbeBenefit extends \HWE_Memberships_Benefit
{
    public function key(): string
    {
        return 'probe_type';
    }

    public function fields(): array
    {
        return array(
            'percent' => array(
                'type'    => self::FIELD_PERCENTAGE,
                'label'   => 'Porcentaje',
                'default' => 0,
            ),
            'flag'    => array(
                'type'    => self::FIELD_BOOLEAN,
                'label'   => 'Bandera',
                'default' => false,
            ),
            'mode'    => array(
                'type'    => self::FIELD_SELECT,
                'label'   => 'Modo',
                'options' => array('a' => 'A', 'b' => 'B'),
                'default' => 'a',
            ),
            'level'   => array(
                'type'    => self::FIELD_LEVEL,
                'label'   => 'Nivel',
                'default' => 0,
            ),
            'cats'    => array(
                'type'    => self::FIELD_CATEGORIES,
                'label'   => 'Categorías',
                'default' => array(),
            ),
            'label'   => array(
                'type'    => self::FIELD_TEXT,
                'label'   => 'Etiqueta',
                'default' => '',
                'max'     => 40,
            ),
            'title'   => array(
                'type'    => self::FIELD_TRANSLATABLE,
                'label'   => 'Título',
                'default' => array(),
                'max'     => 80,
            ),
        );
    }

    public function publicData(int $levelId): array
    {
        return array('key' => $this->key());
    }
}

/** Tipo de beneficio cuya dependencia está apagada en el escenario de prueba. */
final class AdminUnavailableBenefit extends \HWE_Memberships_Benefit
{
    public function key(): string
    {
        return 'unavailable_type';
    }

    public function dependsOn(): ?string
    {
        return 'loyalty:points';
    }

    public function fields(): array
    {
        return array(
            'title'  => array(
                'type'    => self::FIELD_TRANSLATABLE,
                'label'   => 'Título',
                'default' => array(),
                'max'     => 80,
            ),
            'points' => array(
                'type'    => self::FIELD_NUMBER,
                'label'   => 'Puntos',
                'default' => 0,
                'min'     => 0,
                'max'     => 1000,
            ),
        );
    }

    public function publicData(int $levelId): array
    {
        return array('key' => $this->key());
    }
}
