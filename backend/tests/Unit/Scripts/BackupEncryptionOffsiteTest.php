<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * Copias cifradas y fuera del servidor: `backup-cron.sh` cifra con `age` y sube con
 * `rclone`; `restore.sh` descifra; `backup-entrypoint.sh` avisa al arrancar.
 *
 * Antes las copias quedaban EN CLARO en `./backups` del mismo servidor (con la base de
 * datos completa y los secretos del Control Center del export de configuración) y el
 * script solo «recordaba» sincronizar. Ahora:
 *
 *  - Con `BACKUP_AGE_RECIPIENTS`, cada artefacto se cifra (`<nombre>.age`) y no queda
 *    ninguno en claro; si el cifrado falla, la corrida falla y no deja nada de ella.
 *  - Con `BACKUP_RCLONE_REMOTE`, cada artefacto se sube; si la subida falla, la corrida
 *    falla, conserva la copia local y no borra ninguna copia anterior. En el remoto se
 *    borran solo artefactos de copia más viejos que `BACKUP_REMOTE_RETAIN_DAYS`.
 *  - Sin cifrado o sin remoto, la corrida y el arranque lo dicen (log y status).
 *
 * `age` y `rclone` son dobles que registran lo que reciben: el «cifrado» antepone una
 * cabecera con los destinatarios y el descifrado la quita.
 */
final class BackupEncryptionOffsiteTest extends ShellScriptTestCase
{
    private const PASSWORD = 'S3cr3t-pa55';

    protected function setUp(): void
    {
        parent::setUp();

        $this->fakeBinary('mariadb-dump', <<<'SH'
echo "-- MariaDB dump"
echo "CREATE TABLE t (id int);"
SH);
        $this->fakeBinary('mariadb', 'echo "a:1:{s:5:\"brand\";a:0:{}}"');
        $this->fakeBinary('docker', <<<'SH'
echo "docker $*" >> "$CALLS_LOG"
case "$*" in
  *mariadb*)
    cat > "$CALLS_LOG.import"
    echo "IMPORT_BYTES=$(wc -c < "$CALLS_LOG.import" | tr -d ' ')" >> "$CALLS_LOG"
    ;;
esac
exit 0
SH);
        // age -R <fichero> -o <salida> <entrada>  |  age -d -i <identidad> -o <salida> <entrada>
        $this->fakeBinary('age', <<<'SH'
echo "age $*" >> "$CALLS_LOG"
[ "${FAKE_AGE_FAIL:-}" = 1 ] && { echo "age: fallo simulado" >&2; exit 1; }
mode=enc; out=""; rfile=""; ident=""
while [ $# -gt 1 ]; do
  case "$1" in
    -d) mode=dec; shift ;;
    -R) rfile="$2"; shift 2 ;;
    -i) ident="$2"; shift 2 ;;
    -o) out="$2"; shift 2 ;;
    *) break ;;
  esac
done
in="$1"
if [ "$mode" = enc ]; then
  { printf 'FAKE-AGE %s\n' "$(tr '\n' ';' < "$rfile")"; cat "$in"; } > "$out"
else
  [ -f "$ident" ] || { echo "age: sin identidad" >&2; exit 1; }
  head -n1 "$in" | grep -q '^FAKE-AGE ' || { echo "age: no es age" >&2; exit 1; }
  tail -n +2 "$in" > "$out"
fi
SH);
        // rclone copyto <src> <remoto:ruta/nombre>  |  rclone delete <remoto> …
        $this->fakeBinary('rclone', <<<'SH'
echo "rclone $*" >> "$CALLS_LOG"
echo "RCLONE_CONFIG=${RCLONE_CONFIG-<sin definir>}" >> "$CALLS_LOG"
[ "${FAKE_RCLONE_FAIL:-}" = 1 ] && { echo "rclone: sin red (simulado)" >&2; exit 1; }
if [ "$1" = copyto ]; then
  mkdir -p "$FAKE_REMOTE_DIR"
  cp "$2" "$FAKE_REMOTE_DIR/${3##*/}"
fi
exit 0
SH);
    }

    /** @param array<string, string> $env */
    private function runCron(array $env = []): array
    {
        return $this->sh($this->script('backup-cron.sh'), ['manual'], [
            'BACKUP_DIR' => $this->dir . '/out',
            'HWE_BACKUP_LOCK_DIR' => $this->dir . '/lock',
            'MYSQL_PASSWORD' => self::PASSWORD,
            'FAKE_REMOTE_DIR' => $this->dir . '/remote',
        ] + $env);
    }

    /** @return list<string> */
    private function artifacts(string $relative = 'out'): array
    {
        $dir = $this->dir . '/' . $relative;
        $files = is_dir($dir) ? array_values(array_diff(scandir($dir) ?: [], ['.', '..'])) : [];
        $files = array_values(array_filter($files, static fn ($f) => (bool) preg_match('/^(db|uploads|config)-/', $f)));
        sort($files);
        return $files;
    }

    /** @return array<string, mixed> */
    private function backupStatus(): array
    {
        $status = json_decode((string) file_get_contents($this->dir . '/out/hwe-backup-status.json'), true);
        $this->assertIsArray($status);
        return $status;
    }

    private function combined(array $result): string
    {
        return $result['stdout'] . $result['stderr'];
    }

    // ───────────────────────────── cifrado ─────────────────────────────

    public function testCronEncryptsEveryArtifactAndLeavesNothingInPlaintext(): void
    {
        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1primera, age1segunda']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $files = $this->artifacts();
        $this->assertCount(2, $files, implode(',', $files)); // db + config (sin uploads en la prueba)
        foreach ($files as $file) {
            $this->assertStringEndsWith('.age', $file, "$file quedó en claro");
        }
        $db = (string) file_get_contents($this->dir . '/out/' . $files[1]);
        $this->assertStringStartsWith('FAKE-AGE age1primera;age1segunda;', $db, 'Cifrado para todos los destinatarios.');
        $this->assertNotFalse(gzdecode(substr($db, strpos($db, "\n") + 1)), 'Lo cifrado es el gzip del volcado.');
        $this->assertStringNotContainsString('-r ', $this->calls(), 'Los destinatarios van por fichero (-R), no por argumentos.');

        $status = $this->backupStatus();
        $this->assertTrue($status['success']);
        $this->assertTrue($status['encrypted']);
        $this->assertSame($files, $this->sorted($status['files']));
        $this->assertNotContains('unencrypted', $status['warnings']);
    }

    /** @param mixed $files @return list<string> */
    private function sorted($files): array
    {
        $list = array_map('strval', (array) $files);
        sort($list);
        return $list;
    }

    public function testAFailedEncryptionFailsTheRunAndLeavesNoArtifactOfIt(): void
    {
        $old = $this->write('out/db-20200101-000000.sql.gz.age', 'copia buena anterior');
        touch($old, time() - 40 * 86400);

        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'FAKE_AGE_FAIL' => '1']);

        $this->assertNotSame(0, $result['code']);
        $this->assertSame(['db-20200101-000000.sql.gz.age'], $this->artifacts(), 'Ni en claro ni a medias; la anterior sigue.');
        $status = $this->backupStatus();
        $this->assertFalse($status['success']);
        $this->assertStringContainsString('cifr', $status['summary']);
    }

    public function testWithEncryptionThePlaintextIsWrittenOutsideTheBackupDirInAPrivateWorkDir(): void
    {
        // mariadb-dump de pega que, a mitad del volcado, deja constancia de dónde escribe
        // (el padre de su stdout) y de los permisos de ese directorio.
        $this->fakeBinary('mariadb-dump', <<<'SH'
out="$(readlink /proc/$$/fd/1)"
dir="$(dirname "$out")"
echo "DUMP_DIR=$dir MODE=$(stat -c %a "$dir")" >> "$CALLS_LOG"
echo "-- MariaDB dump"
SH);

        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'BACKUP_WORK_DIR' => $this->dir . '/trabajo']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertMatchesRegularExpression(
            '#DUMP_DIR=' . preg_quote($this->dir, '#') . '/trabajo/hwe-backup-work\.\w+ MODE=700#',
            $this->calls(),
            'El volcado en claro se escribe en un directorio 0700 fuera de BACKUP_DIR.'
        );
        foreach ($this->artifacts() as $file) {
            $this->assertStringEndsWith('.age', $file);
        }
        $this->assertSame([], glob($this->dir . '/trabajo/hwe-backup-work.*') ?: [], 'El directorio de trabajo se borra al acabar.');
    }

    public function testAFailedEncryptionAlsoRemovesTheWorkDir(): void
    {
        $result = $this->runCron([
            'BACKUP_AGE_RECIPIENTS' => 'age1clave',
            'BACKUP_WORK_DIR' => $this->dir . '/trabajo',
            'FAKE_AGE_FAIL' => '1',
        ]);

        $this->assertNotSame(0, $result['code']);
        $this->assertSame([], $this->artifacts());
        $this->assertSame([], glob($this->dir . '/trabajo/hwe-backup-work.*') ?: []);
    }

    public function testWithoutAWritableWorkDirTheEncryptedRunFailsWithoutPlaintext(): void
    {
        $this->write('no-es-dir', 'fichero');

        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'BACKUP_WORK_DIR' => $this->dir . '/no-es-dir']);

        $this->assertNotSame(0, $result['code']);
        $this->assertSame([], $this->artifacts(), 'Ni en claro en BACKUP_DIR como plan B.');
        $this->assertStringContainsString('directorio de trabajo', $this->backupStatus()['summary']);
    }

    public function testOrphansOfAnInterruptedRunAreRemovedButOldPlaintextCopiesStay(): void
    {
        $this->write('trabajo/hwe-backup-work.abc123/db-20261220-030000.sql.gz', 'volcado en claro');
        $this->write('out/db-20261220-030000.sql', 'volcado intermedio');
        $this->write('out/db-20261220-030000.sql.gz.age.part', 'medio cifrado');
        $this->write('out/config-20261219-030000.json', '{"en claro":1}');
        $this->write('out/config-20261219-030000.json.age', 'cifrado');
        $this->write('out/db-20261101-030000.sql.gz', 'copia anterior al cifrado');

        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'BACKUP_WORK_DIR' => $this->dir . '/trabajo']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertSame([], glob($this->dir . '/trabajo/hwe-backup-work.*') ?: []);
        $files = $this->artifacts();
        $this->assertNotContains('db-20261220-030000.sql', $files);
        $this->assertNotContains('db-20261220-030000.sql.gz.age.part', $files);
        $this->assertNotContains('config-20261219-030000.json', $files, 'En claro con su .age al lado: resto de un corte.');
        $this->assertContains('config-20261219-030000.json.age', $files);
        $this->assertContains('db-20261101-030000.sql.gz', $files, 'Las copias en claro de antes del cifrado las retira la retención.');
        $this->assertStringContainsString('corrida interrumpida retirado', $result['stdout']);
    }

    public function testWithoutRecipientsTheRunSaysTheCopyIsInPlaintext(): void
    {
        $result = $this->runCron();

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertStringContainsString('SIN CIFRAR', $this->combined($result));
        $status = $this->backupStatus();
        $this->assertFalse($status['encrypted']);
        $this->assertContains('unencrypted', $status['warnings']);
        $this->assertContains('local_only', $status['warnings']);
        $this->assertStringNotContainsString('age ', $this->calls());
    }

    public function testRecipientsWithoutTheAgeBinaryFailTheRunInsteadOfCopyingInPlaintext(): void
    {
        unlink($this->bin . '/age');
        if (trim((string) shell_exec('command -v age')) !== '') {
            $this->markTestSkipped('Esta máquina tiene `age` instalado en el PATH.');
        }

        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave']);

        $this->assertNotSame(0, $result['code']);
        $this->assertSame([], $this->artifacts());
        $this->assertStringContainsString('age', $this->backupStatus()['summary']);
    }

    // ─────────────────────────── fuera del servidor ───────────────────────────

    public function testCronUploadsEveryArtifactToTheRemote(): void
    {
        $result = $this->runCron([
            'BACKUP_AGE_RECIPIENTS' => 'age1clave',
            'BACKUP_RCLONE_REMOTE' => 'offsite:bucket/copias/',
        ]);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertSame($this->artifacts(), $this->artifacts('remote'));
        foreach ($this->artifacts() as $file) {
            $this->assertStringContainsString("offsite:bucket/copias/$file", $this->calls(), 'Sin doble barra ni otra carpeta.');
        }
        $status = $this->backupStatus();
        $this->assertSame('ok', $status['offsite']);
        $this->assertSame([], $status['warnings']);
    }

    /** @return iterable<string, array{string, string}> */
    public static function inlineRemotes(): iterable
    {
        yield 'en línea' => [':s3,access_key_id=AKIAEJEMPLO,secret_access_key=SECRETOEJEMPLO:bucket/copias', '(remoto en línea)'];
        yield 'con parámetros' => ['offsite,secret_access_key=SECRETOEJEMPLO:bucket/copias', 'offsite'];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('inlineRemotes')]
    public function testAnInlineRemoteIsRefusedAndItsParametersNeverReachTheLog(string $remote, string $shown): void
    {
        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'BACKUP_RCLONE_REMOTE' => $remote]);

        $this->assertNotSame(0, $result['code']);
        $out = $this->combined($result) . json_encode($this->backupStatus());
        $this->assertStringNotContainsString('SECRETOEJEMPLO', $out);
        $this->assertStringNotContainsString('AKIAEJEMPLO', $out);
        $this->assertStringContainsString($shown, $out);
        $this->assertStringContainsString('rclone.conf', $this->backupStatus()['summary']);
        $this->assertSame('failed', $this->backupStatus()['offsite']);
        $this->assertStringNotContainsString('rclone copyto', $this->calls(), 'No se sube nada.');
        $this->assertNotSame([], $this->artifacts(), 'La copia local se conserva.');
    }

    public function testTheEntrypointNeverPrintsTheParametersOfAnInlineRemote(): void
    {
        $this->fakeBinary('jq', 'exit 0');
        $this->fakeBinary('crond', 'exit 0');

        $result = $this->sh($this->script('backup-entrypoint.sh'), [], [
            'BACKUP_DIR' => $this->dir . '/out',
            'BACKUP_AGE_RECIPIENTS' => 'age1una',
            'BACKUP_RCLONE_REMOTE' => ':s3,secret_access_key=SECRETOEJEMPLO:bucket',
        ]);

        $out = $this->combined($result);
        $this->assertStringNotContainsString('SECRETOEJEMPLO', $out);
        $this->assertStringContainsString('rclone.conf', $out);
    }

    public function testANamedRemoteWithACommaInItsPathIsStillANamedRemote(): void
    {
        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'BACKUP_RCLONE_REMOTE' => 'offsite:bucket/a,b']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertSame('ok', $this->backupStatus()['offsite']);
    }

    public function testAFailedUploadFailsTheRunButKeepsTheLocalCopyAndPrunesNothing(): void
    {
        $old = $this->write('out/db-20200101-000000.sql.gz', 'copia anterior');
        touch($old, time() - 40 * 86400);

        $result = $this->runCron(['BACKUP_RCLONE_REMOTE' => 'offsite:bucket', 'FAKE_RCLONE_FAIL' => '1']);

        $this->assertNotSame(0, $result['code']);
        $files = $this->artifacts();
        $this->assertContains('db-20200101-000000.sql.gz', $files, 'Con la subida rota no se borra ninguna copia local.');
        $this->assertCount(3, $files, 'La copia local de esta corrida se conserva.');
        $status = $this->backupStatus();
        $this->assertFalse($status['success']);
        $this->assertSame('failed', $status['offsite']);
        $this->assertStringContainsString('offsite:bucket', $status['summary']);
        $this->assertStringNotContainsString('rclone delete', $this->calls());
    }

    public function testTheRemoteIsPrunedByAgeAndOnlyOfBackupArtifacts(): void
    {
        $result = $this->runCron(['BACKUP_RCLONE_REMOTE' => 'offsite:bucket', 'BACKUP_REMOTE_RETAIN_DAYS' => '45']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $delete = array_values(array_filter(
            explode("\n", $this->calls()),
            static fn ($line) => str_starts_with($line, 'rclone delete')
        ));
        $this->assertCount(1, $delete);
        $this->assertStringContainsString('rclone delete offsite:bucket ', $delete[0]);
        $this->assertStringContainsString('--min-age 45d', $delete[0]);
        $this->assertStringContainsString('--max-depth 1', $delete[0]);
        foreach (['db-*.sql.gz', 'db-*.sql.gz.age', 'uploads-*.tar.gz', 'uploads-*.tar.gz.age', 'config-*.json', 'config-*.json.age'] as $pattern) {
            $this->assertStringContainsString("--include $pattern", $delete[0]);
        }
    }

    public function testRemoteRetentionZeroNeverDeletesOnTheRemote(): void
    {
        $result = $this->runCron(['BACKUP_RCLONE_REMOTE' => 'offsite:bucket', 'BACKUP_REMOTE_RETAIN_DAYS' => '0']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertStringContainsString('rclone copyto', $this->calls());
        $this->assertStringNotContainsString('rclone delete', $this->calls());
    }

    public function testWithoutRemoteTheRunSaysTheCopyOnlyLivesOnThisServer(): void
    {
        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertStringContainsString('SIN COPIA FUERA DEL SERVIDOR', $this->combined($result));
        $status = $this->backupStatus();
        $this->assertSame('off', $status['offsite']);
        $this->assertSame(['local_only'], $status['warnings']);
        $this->assertStringNotContainsString('rclone', $this->calls());
    }

    public function testLocalRetentionAlsoPrunesEncryptedArtifacts(): void
    {
        $old = $this->write('out/db-20200101-000000.sql.gz.age', 'vieja');
        touch($old, time() - 40 * 86400);
        $manual = $this->write('out/volcado-a-mano.sql.gz.age', 'no es de la copia');
        touch($manual, time() - 40 * 86400);

        $result = $this->runCron(['BACKUP_AGE_RECIPIENTS' => 'age1clave', 'BACKUP_RETAIN_DAYS' => '7']);

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertNotContains('db-20200101-000000.sql.gz.age', $this->artifacts());
        $this->assertFileExists($manual, 'Solo se borran artefactos de copia.');
    }

    // ───────────────────────────── restauración ─────────────────────────────

    private function writeEnv(): void
    {
        $this->write('.env', "MYSQL_USER=wp\nMYSQL_PASSWORD=" . self::PASSWORD . "\nMYSQL_DATABASE=tienda\n");
    }

    private function encrypted(string $name, string $plain): string
    {
        return $this->write($name, "FAKE-AGE age1clave;\n" . $plain);
    }

    public function testRestoreDecryptsAnEncryptedDumpWithTheIdentity(): void
    {
        $this->writeEnv();
        $sql = "CREATE TABLE t (id int);\nINSERT INTO t VALUES (1);\n";
        $dump = $this->encrypted('db-20260101-030000.sql.gz.age', (string) gzencode($sql));
        $tar = $this->encrypted('uploads-20260101-030000.tar.gz.age', $this->uploadsTar());
        $key = $this->write('clave.txt', 'AGE-SECRET-KEY-PRUEBA');
        mkdir($this->dir . '/backend/wp-content', 0777, true);

        $result = $this->sh($this->script('restore.sh'), ['--identity', $key, $dump, $tar], [], "restore\n");

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertStringContainsString('IMPORT_BYTES=' . strlen($sql), $this->calls());
        $this->assertStringContainsString("-i $key", $this->calls());
        $this->assertFileExists($this->dir . '/backend/wp-content/uploads/foto.txt');
    }

    public function testRestoreReadsTheIdentityFromTheEnvironment(): void
    {
        $this->writeEnv();
        $dump = $this->encrypted('db.sql.gz.age', (string) gzencode("SELECT 1;\n"));
        $key = $this->write('clave.txt', 'AGE-SECRET-KEY-PRUEBA');

        $result = $this->sh($this->script('restore.sh'), [$dump], ['BACKUP_AGE_IDENTITY' => $key], "restore\n");

        $this->assertSame(0, $result['code'], $this->combined($result));
        $this->assertStringContainsString('IMPORT_BYTES=10', $this->calls());
    }

    public function testRestoreOfAnEncryptedDumpWithoutIdentityStopsBeforeTouchingAnything(): void
    {
        $this->writeEnv();
        $dump = $this->encrypted('db.sql.gz.age', (string) gzencode("SELECT 1;\n"));

        $result = $this->sh($this->script('restore.sh'), [$dump], [], "restore\n");

        $this->assertNotSame(0, $result['code']);
        $this->assertStringContainsString('identidad', $this->combined($result));
        $this->assertStringNotContainsString('docker', $this->calls());
    }

    public function testRestoreStopsWhenTheDecryptionFails(): void
    {
        $this->writeEnv();
        $dump = $this->write('db.sql.gz.age', 'no es una copia cifrada');
        $key = $this->write('clave.txt', 'AGE-SECRET-KEY-PRUEBA');

        $result = $this->sh($this->script('restore.sh'), ['--identity', $key, $dump], [], "restore\n");

        $this->assertNotSame(0, $result['code']);
        $this->assertStringContainsString('descifrar', $this->combined($result));
        $this->assertStringNotContainsString('docker', $this->calls());
    }

    private function uploadsTar(): string
    {
        $src = $this->dir . '/tar-src';
        mkdir($src . '/uploads', 0777, true);
        file_put_contents($src . '/uploads/foto.txt', 'foto');
        $tar = $this->dir . '/uploads.tar.gz';
        exec('tar -czf ' . escapeshellarg($tar) . ' -C ' . escapeshellarg($src) . ' uploads');
        return (string) file_get_contents($tar);
    }

    // ───────────────────────────── arranque ─────────────────────────────

    public function testTheEntrypointWarnsAboutPlaintextAndLocalOnlyCopies(): void
    {
        $this->fakeBinary('jq', 'exit 0');
        $this->fakeBinary('crond', 'exit 0');

        $result = $this->sh($this->script('backup-entrypoint.sh'), [], [
            'BACKUP_DIR' => $this->dir . '/out',
        ]);

        $out = $this->combined($result);
        $this->assertStringContainsString('SIN CIFRAR', $out);
        $this->assertStringContainsString('SIN COPIA FUERA DEL SERVIDOR', $out);
    }

    public function testTheEntrypointReportsEncryptionAndRemoteWhenConfigured(): void
    {
        $this->fakeBinary('jq', 'exit 0');
        $this->fakeBinary('crond', 'exit 0');

        $result = $this->sh($this->script('backup-entrypoint.sh'), [], [
            'BACKUP_DIR' => $this->dir . '/out',
            'BACKUP_AGE_RECIPIENTS' => "age1una,age1dos",
            'BACKUP_RCLONE_REMOTE' => 'offsite:bucket',
        ]);

        $out = $this->combined($result);
        $this->assertStringNotContainsString('SIN CIFRAR', $out);
        $this->assertStringNotContainsString('SIN COPIA FUERA DEL SERVIDOR', $out);
        $this->assertStringContainsString('2 destinatario', $out);
        $this->assertStringContainsString('offsite:bucket', $out);
    }

    public function testTheEntrypointRefusesToStartWithRecipientsButWithoutAge(): void
    {
        unlink($this->bin . '/age');
        if (trim((string) shell_exec('command -v age')) !== '') {
            $this->markTestSkipped('Esta máquina tiene `age` instalado en el PATH.');
        }
        $this->fakeBinary('jq', 'exit 0');
        $this->fakeBinary('crond', 'exit 0');
        $this->fakeBinary('apk', 'exit 1');

        $result = $this->sh($this->script('backup-entrypoint.sh'), [], [
            'BACKUP_DIR' => $this->dir . '/out',
            'BACKUP_AGE_RECIPIENTS' => 'age1clave',
        ]);

        $this->assertSame(1, $result['code'], $this->combined($result));
        $this->assertStringContainsString('age', $result['stderr']);
        $this->assertStringNotContainsString('Cron programado', $result['stdout']);
    }
}
