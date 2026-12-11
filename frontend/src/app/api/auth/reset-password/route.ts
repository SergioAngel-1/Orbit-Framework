import { NextResponse } from "next/server";
import { BodyTooLarge, bodyTooLarge, readJsonBody } from "@/lib/api/body";
import { resetPasswordSchema } from "@/lib/validation/auth";
import { guardMutation } from "@/lib/api/guard";
import { logger } from "@/lib/observability/logger";
import { wpFetch } from "@/lib/wordpress/internal-fetch";
import { withHostScope } from "@/lib/hosts/route";

export const dynamic = "force-dynamic";

export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "reset_password", limit: 5, windowSeconds: 300, strict: true },
  });
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = resetPasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten().fieldErrors },
      { status: 422 },
    );
  }

  try {
    const res = await wpFetch(`/wp-json/hwe/v1/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: parsed.data.key,
        login: parsed.data.login,
        new_password: parsed.data.password,
      }),
    });

    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return NextResponse.json(
        { error: data.error || "El enlace no es válido o ya expiró." },
        { status: 400 },
      );
    }

    logger.info({ event: "auth.reset_password.success" }, "Contraseña restablecida");
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    logger.error({
      event: "auth.reset_password.error",
      err: error instanceof Error ? error.message : error,
    });
    return NextResponse.json(
      { error: "Error de conexión con el servidor." },
      { status: 502 },
    );
  }
}
