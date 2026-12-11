<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Loyalty;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Ranura `hwe_loyalty_event_earns` (tiendas por host): una instancia puede impedir que un
 * evento (reseña, cumpleaños, alta) abone puntos, pero nunca darlos donde no los hay.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class EventEarnsSlotTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('error_log')->justReturn(true);
        $this->loadOwnFile('plugins/hwe-loyalty/includes/Events.php');
    }

    public function testWithoutTheSlotEveryEventEarns(): void
    {
        $this->assertTrue(\HWE_Loyalty_Events::eventEarns('registration', 7));
    }

    public function testTheSlotReceivesTheEventAndItsContextAndCanOnlyRemove(): void
    {
        Filters\expectApplied('hwe_loyalty_event_earns')
            ->once()
            ->with(true, 'review', 7, ['product_id' => 9])
            ->andReturn(false);
        $this->assertFalse(\HWE_Loyalty_Events::eventEarns('review', 7, ['product_id' => 9]));
    }

    public function testANonBooleanValueDoesNotEarn(): void
    {
        Filters\expectApplied('hwe_loyalty_event_earns')->andReturn(1);
        $this->assertFalse(\HWE_Loyalty_Events::eventEarns('birthday', 7, ['year' => 2026]));
    }

    public function testTheReviewBirthdayAndRegistrationPathsAskTheSlot(): void
    {
        $events    = (string) file_get_contents(HWE_WP_CONTENT_DIR . '/plugins/hwe-loyalty/includes/Events.php');
        $referrals = (string) file_get_contents(HWE_WP_CONTENT_DIR . '/plugins/hwe-loyalty/includes/Referrals.php');
        $this->assertStringContainsString("self::eventEarns( 'review'", $events);
        $this->assertStringContainsString("self::eventEarns( 'birthday'", $events);
        $this->assertStringContainsString("HWE_Loyalty_Events::eventEarns( 'registration'", $referrals);
    }
}
