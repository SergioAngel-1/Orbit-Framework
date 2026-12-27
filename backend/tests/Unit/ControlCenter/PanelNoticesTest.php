<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\ControlCenter;

use Brain\Monkey\Actions;
use Brain\Monkey\Functions;
use HWE\ControlCenter\AdminNotices;
use HWE\ControlCenter\AdminPage;
use HWE\ControlCenter\PanelNotices;
use HWE\Tests\TestCase;

/**
 * Los avisos de wp-admin se recogen al imprimirse, solo en la pantalla del Control Center, para
 * que `AdminPage` los pinte en su columna lateral.
 */
final class PanelNoticesTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        PanelNotices::take();
    }

    public function testCaptureIsHookedOnlyWhenTheControlCenterScreenLoads(): void
    {
        $hooked = [];
        Functions\when('add_action')->alias(static function (string $hook, mixed $callback) use (&$hooked): void {
            $hooked[$hook][] = $callback;
        });

        AdminPage::register();

        $this->assertContains([PanelNotices::class, 'capture'], $hooked['load-toplevel_page_hwe-config']);
        $this->assertArrayNotHasKey('admin_notices', $hooked, 'En el resto de wp-admin los avisos no se tocan.');
    }

    public function testCaptureWrapsEveryNoticeFromTheFirstToTheLast(): void
    {
        Actions\expectAdded('admin_notices')->once()->with([PanelNotices::class, 'start'], PHP_INT_MIN);
        Actions\expectAdded('all_admin_notices')->once()->with([PanelNotices::class, 'stop'], PHP_INT_MAX);

        PanelNotices::capture();
    }

    public function testWhatIsPrintedBetweenStartAndStopIsKeptOnceInsteadOfEchoed(): void
    {
        $level = ob_get_level();
        ob_start();
        PanelNotices::start();
        echo '<div class="notice"><p>Uno</p></div>';
        // Un aviso que deja abierto su propio buffer no pierde su contenido ni descuadra los niveles.
        ob_start();
        echo '<div class="notice"><p>Dos</p></div>';
        PanelNotices::stop();
        $echoed = (string) ob_get_clean();

        $this->assertSame('', $echoed);
        $this->assertSame($level, ob_get_level());
        $this->assertSame('<div class="notice"><p>Uno</p></div><div class="notice"><p>Dos</p></div>', PanelNotices::take());
        $this->assertSame('', PanelNotices::take());
    }

    public function testStopWithoutStartLeavesTheOutputAlone(): void
    {
        $level = ob_get_level();

        PanelNotices::stop();

        $this->assertSame($level, ob_get_level());
        $this->assertSame('', PanelNotices::take());
    }

    public function testAPanelResultNoticeStaysInPlaceAndOnlyAnErrorInterrupts(): void
    {
        Functions\stubs([
            'esc_attr' => static fn ($v) => (string) $v,
            'esc_html' => static fn ($v) => (string) $v,
        ]);

        $this->assertSame('<div class="notice notice-error inline is-dismissible" role="alert"><p>Mal</p></div>', AdminNotices::notice('error', 'Mal'));
        $this->assertSame('<div class="notice notice-success inline is-dismissible" role="status"><p>Bien</p></div>', AdminNotices::notice('success', 'Bien'));
    }
}
