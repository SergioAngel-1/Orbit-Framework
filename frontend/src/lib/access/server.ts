import "server-only";
import { z } from "zod";
import { wpFetch } from "@/lib/wordpress/internal-fetch";

// ============================================================================
//  Acceso por concesión (tiendas por host): estado de la página de acceso y
//  solicitud, contra `hwe/v1/access/<ámbito>` de WordPress (`hwe-access.php`,
//  solo el BFF). El ámbito lo decide quien llama a partir del `Host`.
// ============================================================================

export const accessStatusSchema = z.object({
  scope: z.string(),
  requirement: z.enum(["session", "grant"]).nullable(),
  approval: z.enum(["manual", "auto"]).nullable(),
  fields: z.array(z.enum(["birthdate", "declaration"])),
  signed_in: z.boolean(),
  status: z.enum(["none", "pending", "approved", "rejected", "revoked"]),
  reason: z.string().nullable(),
});

export type AccessStatus = z.infer<typeof accessStatusSchema>;

/** Datos de una solicitud de acceso que acepta el BFF. */
export const accessRequestSchema = z.object({
  birthdate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  declaration: z.boolean().optional(),
});

export class AccessError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function path(scope: string): string {
  return `/wp-json/hwe/v1/access/${encodeURIComponent(scope)}`;
}

async function parse(res: Response): Promise<AccessStatus> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      body &&
      typeof body === "object" &&
      typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : "unavailable";
    throw new AccessError(res.status >= 500 ? 502 : res.status, code);
  }
  const parsed = accessStatusSchema.safeParse(body);
  if (!parsed.success) throw new AccessError(502, "invalid_response");
  return parsed.data;
}

/** Estado del acceso de un cliente (`userId` 0 = sin sesión) a la tienda `scope`. */
export async function getAccessStatus(
  scope: string,
  userId: number,
): Promise<AccessStatus> {
  const res = await wpFetch(`${path(scope)}?user_id=${Math.max(0, userId)}`, {
    cache: "no-store",
  });
  return parse(res);
}

/** Solicita el acceso a la tienda `scope` para `userId`. */
export async function requestAccess(
  scope: string,
  userId: number,
  input: z.infer<typeof accessRequestSchema>,
): Promise<AccessStatus> {
  const res = await wpFetch(path(scope), {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: userId, ...input }),
  });
  return parse(res);
}
