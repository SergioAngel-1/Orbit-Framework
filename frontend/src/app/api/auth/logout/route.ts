import {
  authCookieName,
  refreshCookieName,
  sessionCookieNames,
} from "@/lib/auth/cookie-names";
import { appendSessionMigration, expiredCookieOptions } from "@/lib/security/cookies";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { guardMutation } from "@/lib/api/guard";
import { revokeToken } from "@/lib/auth/revocation";
import { logger } from "@/lib/observability/logger";
import { withHostScope } from "@/lib/hosts/route";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/logout
 * Revoca el JWT de acceso actual (blocklist en Redis hasta su `exp`) y borra las
 * cookies de sesión, de modo que el token deje de servir aunque se hubiera
 * copiado. Para invalidación global usar /api/auth/logout-all.
 */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "logout", limit: 30, windowSeconds: 60, strict: true },
  });
  if (blocked) return blocked;

  const store = await cookies();

  // Revocar el token de acceso vigente antes de borrar la cookie.
  const currentToken = store.get(authCookieName())?.value;
  if (currentToken) {
    await revokeToken(currentToken);
  }

  store.set(authCookieName(), "", expiredCookieOptions("/", "session"));
  store.set(refreshCookieName(), "", expiredCookieOptions("/", "session"));

  logger.info({ event: "auth.logout" }, "Sesión cerrada correctamente");

  return appendSessionMigration(
    NextResponse.json({ ok: true }, { status: 200 }),
    sessionCookieNames(),
    "clear",
  );
}
