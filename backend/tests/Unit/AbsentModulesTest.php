<?php

declare(strict_types=1);

namespace HWE\Tests\Unit;

use HWE\ControlCenter\Modules as CoreModules;
use HWE\Tests\Modules;
use HWE\Tests\RequiresModules;
use HWE\Tests\TestCase;

/**
 * Tests de un módulo retirado del disco (tools/modules.mjs): se saltan con el motivo, nunca
 * pasan ni fallan. Ver tests/Modules.php y TestCase::loadOwnFile()/requireModules().
 */
final class AbsentModulesTest extends TestCase
{
    private string $tmp = '';

    protected function tearDown(): void
    {
        if ($this->tmp !== '' && is_dir($this->tmp)) {
            exec('rm -rf ' . escapeshellarg($this->tmp));
        }
        parent::tearDown();
    }

    public function testTheModuleOfAPath(): void
    {
        $this->assertSame('loyalty', Modules::fromPath('plugins/hwe-loyalty/includes/Events.php'));
        $this->assertSame('consent-log', Modules::fromPath('/plugins/hwe-consent-log/hwe-consent-log.php'));
        $this->assertNull(Modules::fromPath('plugins/hwe-instance-tienda/plugin.php'), 'Un plugin de instancia no es un módulo.');
        $this->assertNull(Modules::fromPath('mu-plugins/hwe-auth.php'));
        $this->assertNull(Modules::fromPath('plugins/woocommerce/woocommerce.php'));
    }

    public function testAModuleLeftOnlyWithItsReadmeIsAbsent(): void
    {
        $this->tmp = sys_get_temp_dir() . '/hwe-absent-modules-' . bin2hex(random_bytes(4));
        mkdir($this->tmp . '/plugins/hwe-retirado', 0777, true);
        mkdir($this->tmp . '/plugins/hwe-presente', 0777, true);
        file_put_contents($this->tmp . '/plugins/hwe-retirado/README.md', '# retirado');
        file_put_contents($this->tmp . '/plugins/hwe-presente/hwe-presente.php', '<?php');

        $this->assertFalse(Modules::present('retirado', $this->tmp), 'Solo el README (sparse-checkout): ausente.');
        $this->assertFalse(Modules::present('inexistente', $this->tmp));
        $this->assertTrue(Modules::present('presente', $this->tmp));
        $this->assertSame($this->tmp . '/plugins/hwe-retirado/hwe-retirado.php', Modules::mainFile('retirado', $this->tmp));
    }

    public function testTheAttributeWithoutIdsRequiresEveryCoreModule(): void
    {
        $this->assertSame(CoreModules::CORE_IDS, (new RequiresModules())->ids);
        $this->assertSame(['loyalty', 'banners'], (new RequiresModules('loyalty', 'banners'))->ids);
    }

    public function testEveryModuleOfTheCheckoutIsPresentOrRetired(): void
    {
        // Una carpeta de módulo sin archivo principal debe ser un módulo retirado por
        // tools/modules.mjs (solo README.md), no un plugin roto que se saltaría en silencio.
        foreach (glob(HWE_WP_CONTENT_DIR . '/plugins/hwe-*', GLOB_ONLYDIR) ?: [] as $dir) {
            $id = substr(basename($dir), 4);
            if (str_starts_with($id, 'instance-') || Modules::present($id)) {
                continue;
            }
            $this->assertSame(['README.md'], array_values(array_diff(scandir($dir) ?: [], ['.', '..'])), "hwe-$id no tiene hwe-$id.php: o está entero o solo con su README.md.");
        }
        $this->addToAssertionCount(1);
    }

    public function testATestOfAnAbsentModuleIsReportedAsSkippedWithTheReason(): void
    {
        $backend = HWE_BACKEND_DIR;
        $command = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($backend . '/vendor/bin/phpunit')
            . ' --no-configuration --bootstrap ' . escapeshellarg($backend . '/tests/bootstrap.php')
            . ' --cache-directory ' . escapeshellarg($backend . '/.phpunit.cache')
            . ' --display-skipped --colors=never '
            . escapeshellarg($backend . '/tests/Fixtures/absent-module/AbsentModuleProbe.php') . ' 2>&1';
        exec($command, $lines, $exit);
        $out = implode("\n", $lines);

        $this->assertSame(1, $exit, $out);
        $this->assertStringContainsString('Tests: 4, Assertions: 1, Failures: 1, Skipped: 3.', $out);
        $this->assertSame(3, substr_count($out, Modules::skipReason('ausente-de-prueba')), $out);
        $this->assertStringContainsString('testInstancePluginsAreNeverSkipped', $out, 'El plugin de instancia que falta falla.');
        $this->assertStringNotContainsString('No debe llegar aquí', $out);
        $this->assertStringNotContainsString('Errors:', $out, 'Las expectativas pendientes no convierten el salto en error.');
    }
}
