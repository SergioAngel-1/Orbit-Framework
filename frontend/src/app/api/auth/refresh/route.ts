import {
  authCookieName,
  refreshCookieName,
  sessionCookieNames,
} from "@/lib/auth/cookie-names";
import {
  appendSessionMigration,
  sessionCookieOptions,
  expiredCookieOptions,
} from "@/lib/security/cookies";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { fetchGraphQL } from "@/lib/graphql-client";
import { REFRESH_TOKEN_MUTATION } from "@/lib/auth/mutations";
import { getTokenMaxAgeSeconds } from "@/lib/auth/jwt";
import { guardMutation } from "@/lib/api/guard";
import { logger } from "@/lib/observability/logger";
import type { RefreshResponse } from "@/types/auth";
import { withHostScope } from "@/lib/hosts/route";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/refresh
 * Intercambia el refresh token (cookie) por un nuevo JWT de acceso.
 * Endpoint explícito; el middleware también refresca de forma transparente.
 */
export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "refresh", limit: 30, windowSeconds: 60, strict: true },
  });
  if (blocked) return blocked;

  const store = await cookies();
  const refreshToken = store.get(refreshCookieName())?.value;
  if (!refreshToken) {
    logger.warn({ event: "auth.refresh.no_token" }, "Intento de refresh sin token");
    return NextResponse.json({ error: "Sin sesión." }, { status: 401 });
  }

  let data: RefreshResponse;
  try {
    data = await fetchGraphQL<RefreshResponse>(REFRESH_TOKEN_MUTATION, {
      variables: { refreshToken },
      revalidate: 0,
    });
  } catch {
    logger.warn(
      { event: "auth.refresh.invalid" },
      "Refresh token inválido o revocado, cookies limpiadas",
    );
    // Refresh inválido/revocado: limpiamos cookies para forzar re-login.
    store.set(authCookieName(), "", expiredCookieOptions("/", "session"));
    store.set(refreshCookieName(), "", expiredCookieOptions("/", "session"));
    return appendSessionMigration(
      NextResponse.json({ error: "Sesión expirada." }, { status: 401 }),
      sessionCookieNames(),
      "clear",
    );
  }

  const authToken = data.refreshJwtAuthToken.authToken;
  if (!authToken) {
    logger.warn(
      { event: "auth.refresh.no_token" },
      "No se pudo obtener nuevo auth token",
    );
    return NextResponse.json({ error: "No se pudo refrescar." }, { status: 502 });
  }

  store.set(
    authCookieName(),
    authToken,
    sessionCookieOptions(getTokenMaxAgeSeconds(authToken)),
  );

  logger.info({ event: "auth.refresh.success" }, "Token refrescado correctamente");
  return appendSessionMigration(
    NextResponse.json({ ok: true }, { status: 200 }),
    [authCookieName()],
    "set",
  );
}
