import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { guardMutation } from "@/lib/api/guard";
import { BodyTooLarge, bodyTooLarge, readJsonBody } from "@/lib/api/body";
import { withHostScope } from "@/lib/hosts/route";
import { currentScope } from "@/lib/hosts/scope-context";
import {
  AccessError,
  accessRequestSchema,
  getAccessStatus,
  requestAccess,
} from "@/lib/access/server";
import { logger } from "@/lib/observability/logger";

// ============================================================================
//  /api/access — página de acceso de una tienda por host con registro aprobado.
//
//  GET: estado (requisito, datos que pide, y si el cliente tiene sesión y en qué
//  punto está su solicitud; el motivo solo si se la rechazaron o retiraron).
//  POST: solicitar el acceso (sesión obligatoria; CSRF + Origin + rate-limit).
//  El ámbito sale del `Host` (`withHostScope`): en el sitio principal no existe.
// ============================================================================

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function failure(error: unknown): NextResponse {
  if (error instanceof AccessError) {
    return NextResponse.json(
      { error: error.code },
      { status: error.status, headers: NO_STORE },
    );
  }
  logger.error(
    {
      event: "access.failed",
      err: error instanceof Error ? error.message : String(error),
    },
    "No se pudo consultar el acceso de la tienda",
  );
  return NextResponse.json(
    { error: "unavailable" },
    { status: 502, headers: NO_STORE },
  );
}

export const GET = withHostScope(handleGet);

// `request` lo usa `withHostScope` (el ámbito sale de su Host).
async function handleGet(request: Request) {
  void request;
  const scope = currentScope();
  if (!scope) return NextResponse.json({ error: "not_found" }, { status: 404 });
  try {
    const session = await getSession();
    const status = await getAccessStatus(scope, Number(session?.userId ?? 0));
    return NextResponse.json(status, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

export const POST = withHostScope(handlePost);

async function handlePost(request: Request) {
  const blocked = await guardMutation(request, {
    rateLimit: { name: "access_request", limit: 10, windowSeconds: 600 },
  });
  if (blocked) return blocked;
  const scope = currentScope();
  if (!scope) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: "access_session_required" },
      { status: 401, headers: NO_STORE },
    );
  }
  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return bodyTooLarge();
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = accessRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 422 });
  }
  try {
    const status = await requestAccess(scope, Number(session.userId), parsed.data);
    return NextResponse.json(status, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}
