<?php

declare(strict_types=1);

namespace HWE\Tests\Unit\AbandonedCarts;

/** Pedido con correo de facturación y fecha de creación. */
final class TestOrder extends \WC_Order
{
    public string $email = '';
    public int $createdAt = 0;

    public function get_billing_email(): string
    {
        return $this->email;
    }
}
