<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Functions;
use HWE\ControlCenter\Schema;
use HWE\ControlCenter\Walkers\DefaultsWalker;
use HWE\ControlCenter\Walkers\PublicConfigWalker;
use HWE\ControlCenter\WhatsAppOnlyNotice;
use HWE\Tests\TestCase;

/**
 * «Únicamente pagos por WhatsApp» (`payments.whatsapp_only`): la tienda sin checkout. El carrito
 * se envía por WhatsApp al número de Redes (`social.whatsapp`) y no se crea pedido.
 *
 * Fija los campos (públicos, apagados por defecto, condicionados a `whatsapp_enabled`) y el aviso
 * del panel cuando el modo está encendido sin número al que enviar el pedido.
 */
final class WhatsAppOnlyTest extends TestCase
{
    /** @var array<string,mixed> */
    private array $options = [];

    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('get_option')->alias(fn (string $key, mixed $default = false): mixed => $this->options[$key] ?? $default);
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('esc_html')->alias(static fn ($v) => (string) $v);
        Functions\when('__')->returnArg();
        Functions\when('error_log')->justReturn(true);
    }

    private function notices(): string {
        ob_start();
        try {
            WhatsAppOnlyNotice::maybeWarn();
        } finally {
            $out = (string) ob_get_clean();
        }
        return $out;
    }

    public function testFieldsArePublicAndOffByDefault(): void {
        $schema   = Schema::get();
        $defaults = (new DefaultsWalker())->walk($schema);
        $public   = (new PublicConfigWalker())->walk($schema, $defaults);

        $this->assertFalse($public['payments']['whatsapp_only']);
        $this->assertSame('', $public['payments']['whatsapp_only_greeting']);

        $field = $schema['payments']['children']['whatsapp_only'];
        $this->assertSame('boolean', $field['type']);
        $this->assertSame('Únicamente pagos por WhatsApp', $field['label']);
        $this->assertSame(['field' => 'whatsapp_enabled', 'in' => ['1']], $field['show_if']);
        $this->assertSame(['field' => 'whatsapp_enabled', 'in' => ['1']], $schema['payments']['children']['whatsapp_only_greeting']['show_if']);
    }

    public function testWarnsWhenTheModeIsOnWithoutANumber(): void {
        $this->options['hwe_config'] = [
            'payments' => ['whatsapp_enabled' => true, 'whatsapp_only' => true],
            'social'   => ['whatsapp' => '  '],
        ];

        $out = $this->notices();

        $this->assertStringContainsString('notice-warning', $out);
        $this->assertStringContainsString('WhatsApp', $out);
        $this->assertTrue(WhatsAppOnlyNotice::missingNumber());
    }

    public function testSilentWithANumberOrWithTheModeOff(): void {
        $this->options['hwe_config'] = [
            'payments' => ['whatsapp_enabled' => true, 'whatsapp_only' => true],
            'social'   => ['whatsapp' => '+57 300 000 0000'],
        ];
        $this->assertSame('', $this->notices());

        // Sin el link por WhatsApp el modo no cuenta, aunque la casilla quedara marcada.
        $this->options['hwe_config'] = [
            'payments' => ['whatsapp_enabled' => false, 'whatsapp_only' => true],
            'social'   => ['whatsapp' => ''],
        ];
        $this->assertSame('', $this->notices());
        $this->assertFalse(WhatsAppOnlyNotice::active());
    }

    public function testOnlyStoreManagersSeeTheWarning(): void {
        Functions\when('current_user_can')->justReturn(false);
        $this->options['hwe_config'] = [
            'payments' => ['whatsapp_enabled' => true, 'whatsapp_only' => true],
        ];

        $this->assertSame('', $this->notices());
    }
}
