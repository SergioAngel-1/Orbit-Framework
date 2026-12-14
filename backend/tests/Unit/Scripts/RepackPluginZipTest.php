<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scripts;

/**
 * `lib/repack-plugin-zip.php`: los plugins que `setup.sh` instala desde un zip de GitHub
 * acaban SIEMPRE en `wp-content/plugins/<slug>/`.
 *
 * Los releases de WPGraphQL JWT y de WooGraphQL traen los ficheros en la raíz del zip, y
 * WordPress los instalaba en una carpeta con el nombre temporal de la descarga
 * (`jwt-AbC123`): distinta en cada servidor. La copia no guarda `wp-content/plugins`, así
 * que al restaurar en un servidor nuevo `active_plugins` apuntaba a carpetas inexistentes
 * y el catálogo daba 500. Se ejecuta el script real por CLI.
 */
final class RepackPluginZipTest extends ShellScriptTestCase
{
    private const HEADER = "<?php\n/**\n * Plugin Name: Plugin de prueba\n * Version: 1.0\n */\n";

    /** @param array<string, string> $files */
    private function zip(string $name, array $files): string
    {
        $path = $this->dir . '/' . $name;
        $zip = new \ZipArchive();
        $this->assertTrue($zip->open($path, \ZipArchive::CREATE | \ZipArchive::OVERWRITE));
        foreach ($files as $entry => $content) {
            $zip->addFromString($entry, $content);
        }
        $zip->close();
        return $path;
    }

    /** @return array{code: int, stdout: string, stderr: string} */
    private function repack(string $input, string $slug, string $output): array
    {
        $process = proc_open(
            [PHP_BINARY, HWE_BACKEND_DIR . '/scripts/lib/repack-plugin-zip.php', $input, $slug, $output],
            [1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes
        );
        $this->assertIsResource($process);
        $stdout = (string) stream_get_contents($pipes[1]);
        $stderr = (string) stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        return ['code' => proc_close($process), 'stdout' => $stdout, 'stderr' => $stderr];
    }

    /** @return list<string> */
    private function entries(string $path): array
    {
        $zip = new \ZipArchive();
        $this->assertTrue($zip->open($path));
        $names = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $names[] = (string) $zip->getNameIndex($i);
        }
        $zip->close();
        sort($names);
        return $names;
    }

    public function testFilesAtTheRootGoUnderTheSlug(): void
    {
        $in = $this->zip('jwt.zip', [
            'wp-graphql-jwt-authentication.php' => self::HEADER,
            'src/Auth.php' => '<?php',
            'readme.txt' => 'x',
        ]);
        $out = $this->dir . '/out.zip';

        $result = $this->repack($in, 'wp-graphql-jwt-authentication', $out);

        $this->assertSame(0, $result['code'], $result['stderr']);
        $this->assertSame("wp-graphql-jwt-authentication.php\n", $result['stdout']);
        $this->assertSame([
            'wp-graphql-jwt-authentication/',
            'wp-graphql-jwt-authentication/readme.txt',
            'wp-graphql-jwt-authentication/src/Auth.php',
            'wp-graphql-jwt-authentication/wp-graphql-jwt-authentication.php',
        ], $this->entries($out));
    }

    public function testASingleTopFolderIsRenamedToTheSlug(): void
    {
        // Un zipball de GitHub: `<owner>-<repo>-<commit>/…`.
        $in = $this->zip('cors.zip', [
            'funkhaus-wp-graphql-cors-b86f9d4/wp-graphql-cors.php' => self::HEADER,
            'funkhaus-wp-graphql-cors-b86f9d4/includes/a.php' => '<?php',
        ]);
        $out = $this->dir . '/out.zip';

        $result = $this->repack($in, 'wp-graphql-cors', $out);

        $this->assertSame(0, $result['code'], $result['stderr']);
        $this->assertSame([
            'wp-graphql-cors/',
            'wp-graphql-cors/includes/a.php',
            'wp-graphql-cors/wp-graphql-cors.php',
        ], $this->entries($out));
    }

    public function testAZipWithoutAPluginHeaderIsRejected(): void
    {
        $in = $this->zip('nada.zip', ['readme.txt' => 'x', 'a.php' => '<?php echo 1;']);
        $out = $this->dir . '/out.zip';

        $result = $this->repack($in, 'algo', $out);

        $this->assertSame(1, $result['code']);
        $this->assertStringContainsString('Plugin Name', $result['stderr']);
        $this->assertFileDoesNotExist($out);
    }

    public function testAnEntryThatClimbsOutIsRejected(): void
    {
        $in = $this->zip('malo.zip', ['plugin.php' => self::HEADER, '../../evil.php' => '<?php']);

        $result = $this->repack($in, 'algo', $this->dir . '/out.zip');

        $this->assertSame(1, $result['code']);
        $this->assertStringContainsString('insegura', $result['stderr']);
    }

    public function testAnInvalidSlugIsRejected(): void
    {
        $in = $this->zip('ok.zip', ['plugin.php' => self::HEADER]);

        $result = $this->repack($in, '../fuera', $this->dir . '/out.zip');

        $this->assertSame(1, $result['code']);
    }
}
