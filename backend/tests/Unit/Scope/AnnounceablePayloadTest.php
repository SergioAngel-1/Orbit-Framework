<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `hwe-scope.php`: la carga del webhook de producto lleva `hwe_announce`, que un módulo
 * puede poner a `false` (y nunca a `true` si otro ya lo quitó con un valor no booleano).
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class AnnounceablePayloadTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        $this->loadOwnFile('mu-plugins/hwe-scope.php');
    }

    public function testProductPayloadIsAnnounceableByDefault(): void
    {
        $payload = hwe_scope_webhook_payload(['id' => 7, 'slug' => 'vela'], 'product', 7);
        $this->assertTrue($payload['hwe_announce']);
    }

    public function testAFilterCanRemoveTheAnnouncement(): void
    {
        Filters\expectApplied('hwe_product_announceable')->andReturn(false);
        $payload = hwe_scope_webhook_payload(['id' => 7], 'product', 7);
        $this->assertFalse($payload['hwe_announce']);
    }

    public function testANonBooleanFilterValueDoesNotAnnounce(): void
    {
        Filters\expectApplied('hwe_product_announceable')->andReturn('yes');
        $this->assertFalse(hwe_product_announceable(7));
    }

    public function testOtherResourcesAreUntouched(): void
    {
        $this->assertSame(['id' => 3], hwe_scope_webhook_payload(['id' => 3], 'order', 3));
    }
}
