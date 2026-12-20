<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Memberships;

// Tipos de beneficio de prueba de BenefitsRegistryTest. Heredan de `HWE_Memberships_Benefit`,
// así que el test carga este fichero en setUp(), DESPUÉS de cargar la clase base con
// loadOwnFile(): con el módulo `memberships` fuera del disco el test se salta en vez de
// romper la carga del fichero (tests/Modules.php).

/**
 * Tipo de prueba con todos los campos que declara el contrato: número, porcentaje, booleano,
 * selección, nivel, categorías, texto y texto traducible.
 */
final class BenefitsTestProbe extends \HWE_Memberships_Benefit
{
    public function key(): string
    {
        return 'probe';
    }

    public function fields(): array
    {
        return [
            'count'      => ['type' => self::FIELD_NUMBER, 'min' => 1, 'max' => 10, 'default' => 3],
            'percent'    => ['type' => self::FIELD_PERCENTAGE, 'default' => 0],
            'flag'       => ['type' => self::FIELD_BOOLEAN, 'default' => false],
            'mode'       => ['type' => self::FIELD_SELECT, 'options' => ['a' => 'A', 'b' => 'B'], 'default' => 'a'],
            'level'      => ['type' => self::FIELD_LEVEL, 'default' => 0],
            'categories' => ['type' => self::FIELD_CATEGORIES, 'default' => []],
            'label'      => ['type' => self::FIELD_TEXT, 'default' => '', 'max' => 5],
            'title'      => ['type' => self::FIELD_TRANSLATABLE, 'default' => [], 'max' => 10],
        ];
    }

    public function publicData(int $levelId): array
    {
        return ['key' => $this->key()];
    }
}

/** Tipo de prueba con una dependencia configurable. */
final class BenefitsTestDependencyProbe extends \HWE_Memberships_Benefit
{
    public static ?string $dependency = null;

    public function key(): string
    {
        return 'dep_probe';
    }

    public function dependsOn(): ?string
    {
        return self::$dependency;
    }

    public function fields(): array
    {
        return [
            'title' => ['type' => self::FIELD_TRANSLATABLE, 'default' => [], 'max' => 80],
        ];
    }

    public function publicData(int $levelId): array
    {
        return ['key' => $this->key(), 'title' => $this->configFor($levelId)['title'] ?? []];
    }
}

/** Declaración sin clave: debe descartarse. */
final class BenefitsTestNoKeyProbe extends \HWE_Memberships_Benefit
{
    public function key(): string
    {
        return '';
    }

    public function publicData(int $levelId): array
    {
        return [];
    }
}

/** Declaración que intenta pisar la clave del núcleo: debe descartarse. */
final class BenefitsTestCoreClashProbe extends \HWE_Memberships_Benefit
{
    public function key(): string
    {
        return 'info_perk';
    }

    public function publicData(int $levelId): array
    {
        return [];
    }
}

/** Declaración que intenta ocupar una clave reservada para una tarea futura. */
final class BenefitsTestReservedProbe extends \HWE_Memberships_Benefit
{
    public function key(): string
    {
        return 'member_discount';
    }

    public function publicData(int $levelId): array
    {
        return [];
    }
}

/** Tipo de prueba que cuenta cuántas veces se registran sus hooks. */
final class BenefitsTestHooksProbe extends \HWE_Memberships_Benefit
{
    public static int $registered = 0;
    public static ?string $dependency = null;

    public function key(): string
    {
        return 'hooks_probe';
    }

    public function dependsOn(): ?string
    {
        return self::$dependency;
    }

    public function publicData(int $levelId): array
    {
        return ['key' => $this->key()];
    }

    protected function registerHooks(): void
    {
        ++self::$registered;
    }
}
