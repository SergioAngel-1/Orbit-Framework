<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * `backup-entrypoint.sh`: si el contenedor no puede escribir en `./backups`, falla al
 * arrancar con un error claro, en vez de programar un cron que nunca deja copia.
 *
 * El contenedor corre como root con `cap_drop: ALL`: sin `CAP_DAC_OVERRIDE`, root NO puede
 * escribir en una carpeta del usuario de operación con modo 755 (lo normal tras un
 * `mkdir -p backups`). El cron arrancaba, cada copia fallaba y nada lo decía en el
 * arranque. Se ejecuta con una carpeta sin permiso de escritura para el usuario de la prueba.
 */
final class BackupEntrypointTest extends ShellScriptTestCase
{
    public function testAnUnwritableBackupDirStopsTheContainerWithTheFix(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            $this->markTestSkipped('Como root el permiso de escritura no se puede negar.');
        }
        $this->fakeBinary('mariadb-dump', 'exit 0');
        $this->fakeBinary('jq', 'exit 0');
        $dest = $this->dir . '/backups';
        mkdir($dest, 0555);

        try {
            $result = $this->sh($this->script('backup-entrypoint.sh'), [], ['BACKUP_DIR' => $dest]);
        } finally {
            chmod($dest, 0755);
        }

        $this->assertSame(1, $result['code'], $result['stdout'] . $result['stderr']);
        $this->assertStringContainsString('no puede escribir', $result['stderr']);
        $this->assertStringContainsString('chown root:33 backups', $result['stderr']);
        $this->assertStringContainsString('chmod 2770 backups', $result['stderr']);
        $this->assertStringNotContainsString('Cron programado', $result['stdout']);
    }
}
