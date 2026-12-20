<?php

declare(strict_types=1);

namespace HWE\Tests;

use Brain\Monkey;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use PHPUnit\Framework\TestCase as PHPUnitTestCase;

/**
 * Base de los tests del backend: levanta y desmonta Brain Monkey (las funciones
 * y hooks de WordPress simulados) y cuenta las expectativas de Mockery.
 *
 * Ver tests/bootstrap.php para el patrón de carga de archivos bajo prueba.
 */
abstract class TestCase extends PHPUnitTestCase
{
    use MockeryPHPUnitIntegration;

    protected function setUp(): void
    {
        parent::setUp();
        $this->requireModules(...$this->modulesRequiredByAttributes());
        Monkey\setUp();
    }

    protected function tearDown(): void
    {
        if ($this->status()->isSkipped()) {
            // Saltado a medias (p. ej. por un módulo fuera del disco): las expectativas ya
            // declaradas no se cumplirán, y verificarlas convertiría el salto en un error.
            Monkey\Container::instance()->reset();
            \Mockery::resetContainer();
            \Patchwork\restoreAll();
        } else {
            Monkey\tearDown();
        }
        parent::tearDown();
    }

    /**
     * Carga un archivo propio (mu-plugin, plugin o tema) relativo a wp-content/.
     * Hazlo tras declarar las expectativas de hooks: ver tests/bootstrap.php.
     *
     * Si la ruta es de un plugin de módulo que no está en disco (instancia con el módulo
     * retirado por tools/modules.mjs), el test se SALTA con el motivo: ver tests/Modules.php.
     */
    protected function loadOwnFile(string $relativeToWpContent): void
    {
        $module = Modules::fromPath($relativeToWpContent);
        if ($module !== null) {
            $this->requireModules($module);
        }
        $path = HWE_WP_CONTENT_DIR . '/' . ltrim($relativeToWpContent, '/');
        $this->assertFileExists($path);
        require_once $path;
    }

    /**
     * Salta el test si falta en disco alguno de los módulos (ids sin `hwe-`). Para los tests
     * que leen o cargan el código de un módulo sin pasar por `loadOwnFile()`.
     */
    protected function requireModules(string ...$ids): void
    {
        foreach ($ids as $id) {
            if (!Modules::present($id)) {
                $this->markTestSkipped(Modules::skipReason($id));
            }
        }
    }

    /**
     * Módulos que exigen los atributos `#[RequiresModules]` de la clase (y sus padres) y del
     * método del test.
     *
     * @return list<string>
     */
    private function modulesRequiredByAttributes(): array
    {
        $ids = [];
        for ($class = new \ReflectionClass($this); $class !== false; $class = $class->getParentClass()) {
            foreach ($class->getAttributes(RequiresModules::class) as $attribute) {
                array_push($ids, ...$attribute->newInstance()->ids);
            }
        }
        if (method_exists($this, $this->name())) {
            foreach ((new \ReflectionMethod($this, $this->name()))->getAttributes(RequiresModules::class) as $attribute) {
                array_push($ids, ...$attribute->newInstance()->ids);
            }
        }
        return array_values(array_unique($ids));
    }
}
