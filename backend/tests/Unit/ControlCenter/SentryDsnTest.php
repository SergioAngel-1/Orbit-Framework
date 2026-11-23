<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Functions;
use HWE\ControlCenter\AdminSave;
use HWE\ControlCenter\FieldTypes\FieldType;
use HWE\ControlCenter\FieldTypes\Registry;
use HWE\ControlCenter\FieldTypes\SentryDsnType;
use HWE\ControlCenter\PanelMap;
use HWE\ControlCenter\RestApi;
use HWE\ControlCenter\SaveNotices;
use HWE\ControlCenter\Schema;
use HWE\ControlCenter\Storage;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;

/**
 * Integraciones → Sentry: el DSN que activa la monitorización de errores.
 *
 * Es un campo PÚBLICO por diseño de Sentry (el navegador necesita el DSN), así que sale en
 * `/wp-json/hwe/v1/config` y nunca se guarda en el almacén de secretos. Lo que se valida es
 * la forma: un valor que no parezca un DSN se descarta para no dejar la monitorización
 * apagada con un valor que parece configurado.
 */
final class SentryDsnTest extends TestCase
{
    private const VALID_DSN = 'https://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/1234567';

    /** @var array<string,mixed> Opciones de WordPress simuladas. */
    private array $options = [];

    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('get_option')->alias(fn (string $key, mixed $default = false): mixed => $this->options[$key] ?? $default);
        Functions\when('update_option')->alias(function (string $key, mixed $value): bool {
            $this->options[$key] = $value;
            return true;
        });
        Functions\stubs([
            'sanitize_text_field'     => static fn ($v) => is_string($v) ? trim(strip_tags($v)) : '',
            'sanitize_textarea_field' => static fn ($v) => is_string($v) ? trim(strip_tags($v)) : '',
            'sanitize_email'          => static fn ($v) => (string) $v,
            'esc_url_raw'             => static fn ($v) => (string) $v,
        ]);
        Functions\stubTranslationFunctions();
        Functions\when('error_log')->justReturn(true);
        Functions\when('get_site_icon_url')->justReturn('');
    }

    /** @return array<string,mixed> */
    private function publicConfig(): array
    {
        return RestApi::handleGet(new \WP_REST_Request())->get_data();
    }

    public function testTheFieldIsPublicAndExplainsWhereTheDsnComesFrom(): void
    {
        $field       = Schema::get()['integrations']['children']['sentry_dsn'];
        $description = (string) ($field['description'] ?? '');

        $this->assertSame('sentry_dsn', $field['type']);
        $this->assertTrue($field['public'], 'El navegador necesita el DSN: es público por diseño.');
        $this->assertStringContainsString('Client Keys (DSN)', $description);
        $this->assertStringContainsStringIgnoringCase('vacío', $description);
        $this->assertStringContainsStringIgnoringCase('reconstruir', $description);
    }

    #[DataProvider('validDsns')]
    public function testItAcceptsWellFormedDsns(string $dsn): void
    {
        $this->assertSame($dsn, Registry::get('sentry_dsn')->sanitize([], $dsn));
    }

    /** @return array<string,array{0:string}> */
    public static function validDsns(): array
    {
        return [
            'ingesta regional de sentry.io'   => [self::VALID_DSN],
            'sentry.io a secas'               => ['https://0123456789abcdef0123456789abcdef@sentry.io/42'],
            'ingesta de la UE'                => ['https://0123456789abcdef0123456789abcdef@o1.ingest.de.sentry.io/99'],
            'barra final opcional'            => ['https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/99/'],
            'ids largos de organización y proyecto' => ['https://0123456789abcdef0123456789abcdef@o4500000000000000.ingest.us.sentry.io/4500000000000001'],
        ];
    }

    #[DataProvider('invalidDsns')]
    public function testItKeepsThePreviousValueAndExplainsWhyForAnythingThatIsNotADsn(string $raw): void
    {
        SaveNotices::pull();

        $this->assertSame(FieldType::SKIP, Registry::get('sentry_dsn')->sanitize([], $raw));

        $notices = SaveNotices::pull();
        $this->assertCount(1, $notices);
        $this->assertStringContainsString('Client Keys (DSN)', $notices[0]);
        $this->assertStringContainsString('se conserva el anterior', $notices[0]);
        $this->assertStringNotContainsString($raw, $notices[0], 'El aviso no repite lo pegado.');
    }

    /** @return array<string,array{0:string}> */
    public static function invalidDsns(): array
    {
        return [
            'http'                          => ['http://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/123'],
            'clave corta'                   => ['https://abc@o0.ingest.us.sentry.io/123'],
            'clave no hexadecimal'          => ['https://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz@o0.ingest.us.sentry.io/123'],
            'sin proyecto numérico'         => ['https://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/abc'],
            'sin host'                      => ['https://0123456789abcdef0123456789abcdef/123'],
            'host que no es de sentry.io'   => ['https://0123456789abcdef0123456789abcdef@sentry.example.com/7'],
            'sentry.io como prefijo'        => ['https://0123456789abcdef0123456789abcdef@sentry.io.example.com/7'],
            'dominio que acaba igual'       => ['https://0123456789abcdef0123456789abcdef@evilsentry.io/7'],
            'con puerto'                    => ['https://0123456789abcdef0123456789abcdef@o0.ingest.sentry.io:8443/7'],
            'con query'                     => ['https://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/123?x=1'],
            'una URL del panel'             => ['https://sentry.io/settings/project/client-keys/'],
            'un token pegado'               => ['sntrys_0123456789abcdef'],
        ];
    }

    public function testAnEmptyValueMeansDisabled(): void
    {
        $this->assertSame('', Registry::get('sentry_dsn')->sanitize([], ''));
        $this->assertSame('', Registry::get('sentry_dsn')->sanitize([], null));
    }

    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function testTheStoredDsnReachesThePublicConfig(): void
    {
        [$config, $secrets] = AdminSave::sanitizeAndSplit(Schema::get(), [
            'integrations' => ['sentry_dsn' => '  ' . self::VALID_DSN . '  '],
        ]);
        Storage::merge($config);

        $this->assertSame(self::VALID_DSN, Storage::get(['integrations', 'sentry_dsn']));
        $this->assertSame(self::VALID_DSN, $this->publicConfig()['integrations']['sentry_dsn']);
        $this->assertArrayNotHasKey('sentry_dsn', $secrets['integrations'] ?? [], 'El DSN no es un secreto.');
        $this->assertArrayNotHasKey('sentry_dsn', $this->options['hwe_config_secrets'] ?? []);
    }

    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function testAnInvalidValueDoesNotOverwriteTheStoredDsn(): void
    {
        [$config] = AdminSave::sanitizeAndSplit(Schema::get(), [
            'integrations' => ['sentry_dsn' => self::VALID_DSN],
        ]);
        Storage::merge($config);

        [$config] = AdminSave::sanitizeAndSplit(Schema::get(), [
            'integrations' => ['sentry_dsn' => 'https://sentry.io/settings/'],
        ]);
        Storage::merge($config);

        $this->assertArrayNotHasKey('sentry_dsn', $config['integrations'] ?? []);
        $this->assertSame(self::VALID_DSN, Storage::get(['integrations', 'sentry_dsn']));
        $this->assertSame(self::VALID_DSN, $this->publicConfig()['integrations']['sentry_dsn']);
    }

    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function testEmptyingTheFieldTurnsMonitoringOff(): void
    {
        [$config] = AdminSave::sanitizeAndSplit(Schema::get(), [
            'integrations' => ['sentry_dsn' => self::VALID_DSN],
        ]);
        Storage::merge($config);
        [$config] = AdminSave::sanitizeAndSplit(Schema::get(), [
            'integrations' => ['sentry_dsn' => ''],
        ]);
        Storage::merge($config);

        $this->assertSame('', $this->publicConfig()['integrations']['sentry_dsn']);
    }

    public function testThePanelMapPlacesTheFieldInServicesAndPrivacy(): void
    {
        // Monitorización técnica, no marketing: va con los servicios, no con los píxeles.
        $this->assertContains('integrations.sentry_dsn', self::collectPaths(PanelMap::tabs()['services']));
        $this->assertNotContains('integrations.sentry_dsn', self::collectPaths(PanelMap::tabs()['marketing']));
    }

    /** @return list<string> */
    private static function collectPaths(mixed $node): array
    {
        if (!is_array($node)) {
            return [];
        }
        $paths = isset($node['paths']) && is_array($node['paths']) ? array_values($node['paths']) : [];
        foreach ($node as $child) {
            $paths = array_merge($paths, self::collectPaths($child));
        }
        return $paths;
    }

    public function testTheTypeIsRegisteredInTheCoreRegistry(): void
    {
        $this->assertInstanceOf(SentryDsnType::class, Registry::get('sentry_dsn'));
    }
}
