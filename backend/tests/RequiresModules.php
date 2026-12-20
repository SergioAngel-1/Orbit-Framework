<?php

declare(strict_types=1);

namespace HWE\Tests;

use Attribute;
use HWE\ControlCenter\Modules as CoreModules;

/**
 * El test (o todos los de la clase) usa como datos los plugins de módulo EN DISCO: sin alguno
 * de ellos (instancia con módulos retirados por tools/modules.mjs) se salta con el motivo, como
 * los que cargan su código con `loadOwnFile()`. Lo comprueba `TestCase::setUp()`.
 *
 * Sin argumentos exige los once módulos del núcleo (`Modules::CORE_IDS` del Control Center):
 * para los tests que esperan el catálogo completo (pestañas, recuentos, orden).
 *
 * El salto ocurre al principio de `TestCase::setUp()`: el resto del setUp de la clase no corre,
 * pero su tearDown sí (PHPUnit no admite requisitos propios antes del setUp). Un tearDown de una
 * clase con este atributo no debe suponer que su setUp terminó.
 */
#[Attribute(Attribute::TARGET_CLASS | Attribute::TARGET_METHOD)]
final class RequiresModules
{
    /** @var list<string> */
    public readonly array $ids;

    public function __construct(string ...$ids)
    {
        $this->ids = $ids === [] ? CoreModules::CORE_IDS : array_values($ids);
    }
}
