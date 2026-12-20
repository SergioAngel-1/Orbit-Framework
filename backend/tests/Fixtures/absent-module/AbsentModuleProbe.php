<?php

declare(strict_types=1);

namespace HWE\Tests\Fixtures;

use Brain\Monkey\Actions;
use HWE\Tests\RequiresModules;
use HWE\Tests\TestCase;

/**
 * Sonda de tests/Unit/AbsentModulesTest.php: la lanza un PHPUnit aparte. Simula una instancia
 * con un módulo retirado del disco (`hwe-ausente-de-prueba` no existe) y comprueba que el
 * test se SALTA con el motivo, también cuando ya había expectativas declaradas que no se
 * cumplirán. No acaba en `Test.php`: la suite normal no la descubre.
 */
final class AbsentModuleProbe extends TestCase
{
    public function testLoadOwnFileSkipsWithPendingExpectations(): void
    {
        Actions\expectAdded('init')->once();
        $this->loadOwnFile('plugins/hwe-ausente-de-prueba/includes/Code.php');
        $this->fail('No debe llegar aquí: el módulo no está en disco.');
    }

    public function testRequireModulesSkips(): void
    {
        $this->requireModules('ausente-de-prueba');
        $this->fail('No debe llegar aquí: el módulo no está en disco.');
    }

    #[RequiresModules('ausente-de-prueba')]
    public function testTheAttributeSkipsBeforeSetUp(): void
    {
        $this->fail('No debe llegar aquí: el módulo no está en disco.');
    }

    public function testInstancePluginsAreNeverSkipped(): void
    {
        // Un plugin de instancia que falta es un error de verdad, no un módulo retirado.
        $this->loadOwnFile('plugins/hwe-instance-ausente-de-prueba/plugin.php');
    }
}
