<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\GraphqlProtection;

use Brain\Monkey\Functions;
use HWE\Tests\TestCase;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Una LECTURA de GraphQL con `errors` no responde 200.
 *
 * WPGraphQL contesta 200 aunque la respuesta traiga `errors` (p. ej. «Cannot query field
 * "productCategories"» con WooGraphQL apagado tras restaurar en un servidor nuevo). La Data
 * Cache de Next guarda TODA respuesta 200 de un `fetch` con caché, así que ese error se
 * quedaba guardado: arreglado WordPress, las páginas seguían en 500 hasta revalidar a mano.
 * El BFF trata cualquier `errors` como fallo (`lib/graphql-client.ts`), así que guardarla
 * no sirve a nadie. Con un 500 Next no la guarda, y el cliente sigue leyendo los `errors`
 * del cuerpo (tipo «graphql», sin reintentos).
 *
 * Las mutaciones no se tocan: nunca se cachean y sus errores son respuestas de negocio.
 */
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class ErrorStatusTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('wp_get_environment_type')->justReturn('production');
        $this->loadOwnFile('mu-plugins/graphql-protection.php');
    }

    public function testAQueryWithErrorsIsNot200(): void
    {
        $response = ['errors' => [['message' => 'Cannot query field "productCategories" on type "RootQuery".']]];

        $this->assertSame(500, hwe_graphql_error_status(200, $response, $response, '{ productCategories { nodes { id } } }'));
    }

    public function testPartialDataWithErrorsIsNot200Either(): void
    {
        // El BFF lanza ante cualquier `errors`, también con datos parciales.
        $response = ['data' => ['product' => null], 'errors' => [['message' => 'No product ID was found']]];

        $this->assertSame(500, hwe_graphql_error_status(200, $response, $response, 'query Product { product(id: "x") { id } }'));
    }

    public function testAnExecutionResultObjectIsReadToo(): void
    {
        $response = new \GraphQL\Executor\ExecutionResult(null, [new \Exception('boom')]);

        $this->assertSame(500, hwe_graphql_error_status(200, $response, $response, '{ x }'));
    }

    public function testABatchWithOneFailedOperationIsNot200(): void
    {
        $response = [['data' => ['a' => 1]], ['errors' => [['message' => 'x']]]];

        $this->assertSame(500, hwe_graphql_error_status(200, $response, $response, ''));
    }

    public function testAClean200StaysAsIs(): void
    {
        $response = ['data' => ['products' => ['nodes' => []]]];

        $this->assertSame(200, hwe_graphql_error_status(200, $response, $response, '{ products { nodes { id } } }'));
    }

    public function testMutationsAreLeftAlone(): void
    {
        $response = ['errors' => [['message' => 'Contraseña incorrecta']]];

        $this->assertSame(200, hwe_graphql_error_status(200, $response, $response, "  mutation Login {\n login { authToken } }"));
    }

    public function testAnotherStatusIsNotOverwritten(): void
    {
        $response = ['errors' => [['message' => 'x']]];

        $this->assertSame(403, hwe_graphql_error_status(403, $response, $response, '{ x }'));
    }

    public function testTheFilterIsRegistered(): void
    {
        $this->assertNotFalse(has_filter('graphql_response_status_code', 'hwe_graphql_error_status'));
    }
}
