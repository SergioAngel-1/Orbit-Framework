<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\Scope;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * `mu-plugins/hwe-scope.php`: el ámbito que manda el BFF solo vale con el secreto interno.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class RequestScopeTest extends TestCase
{
    private const SECRET = 'secreto-interno-de-prueba-0123456789';

    protected function setUp(): void
    {
        define('HWE_REVALIDATION_SECRET', self::SECRET);
        parent::setUp();
        $_SERVER = [];
        Functions\when('wp_unslash')->returnArg();
        Functions\when('error_log')->justReturn(true);
        $this->loadOwnFile('mu-plugins/hwe-scope.php');
    }

    public function testWithoutHeaderTheScopeIsMain(): void
    {
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::SECRET;
        $this->assertSame('', hwe_request_scope());
    }

    public function testTheHeaderCountsOnlyWithTheInternalSecret(): void
    {
        $_SERVER['HTTP_X_HWE_SCOPE'] = 'norte';
        $this->assertSame('', hwe_request_scope(), 'sin secreto, la cabecera no cuenta');

        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = 'otro-secreto';
        $this->assertSame('', hwe_request_scope(), 'con un secreto incorrecto, tampoco');

        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::SECRET;
        $this->assertSame('norte', hwe_request_scope());
    }

    public function testAnInvalidIdFallsBackToMain(): void
    {
        $_SERVER['HTTP_X_HWE_INTERNAL_SECRET'] = self::SECRET;
        $_SERVER['HTTP_X_HWE_SCOPE'] = 'Norte; DROP';
        $this->assertSame('', hwe_request_scope());
    }
}
