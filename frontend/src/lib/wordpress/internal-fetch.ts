import "server-only";
import { scopeHeaders } from "@/lib/hosts/scope-context";
import {
  signInternalRequest,
  withoutInternalAuth,
  type SignableBody,
} from "@/lib/security/internal-secret";

// ============================================================================
//  Llamadas del BFF a WordPress por la red interna — SOLO servidor.
//
//  Con el mu-plugin `hwe-bff-only`, WordPress rechaza (404) GraphQL, la Store API
//  y `hwe/v1/auth|consent` sin la firma interna. Para que NINGUNA llamada se
//  olvide de ella, las rutas y librerías no construyen URLs de WordPress ni llaman a
//  `fetch` por su cuenta: usan `wpFetch`. Los clientes de GraphQL, wc/v3 y Store API
//  hacen lo mismo con `signInternalRequest()`. La guarda
//  `lib/security/wordpress-calls.test.ts` lo comprueba sobre todo el código.
// ============================================================================

const DEFAULT_GRAPHQL_URL = "http://wordpress:80/graphql";

/** ¿Hay un WordPress configurado de forma explícita? (Si no, se usa el servicio de Docker por defecto.) */
export function wpIsConfigured(): boolean {
  return Boolean(process.env.WORDPRESS_INTERNAL_API_URL);
}

/** Endpoint GraphQL de WordPress por la red interna (`WORDPRESS_INTERNAL_API_URL`). */
export function wpGraphqlUrl(): string {
  return (process.env.WORDPRESS_INTERNAL_API_URL || DEFAULT_GRAPHQL_URL).replace(
    /\/$/,
    "",
  );
}

/** Base de WordPress por la red interna: la URL de GraphQL sin `/graphql`. */
export function wpBaseUrl(): string {
  return wpGraphqlUrl().replace(/\/graphql$/, "");
}

export type WpFetchInit = RequestInit & {
  /** Opciones de la capa de caché de Next (ISR / revalidación por tag). */
  next?: { revalidate?: number | false; tags?: string[] };
};

/**
 * El cuerpo como algo que se puede firmar byte a byte. `URLSearchParams` se pasa a texto
 * (con su `Content-Type`, que `fetch` ya no pondría solo). Un `FormData`, un `Blob` o un
 * stream no se firman: WordPress no puede leer el cuerpo crudo de un multipart.
 */
function signableBody(
  body: RequestInit["body"],
  headers: Record<string, string>,
): SignableBody {
  if (body === undefined || body === null) return body;
  if (
    typeof body === "string" ||
    body instanceof Uint8Array ||
    body instanceof ArrayBuffer
  ) {
    return body;
  }
  if (body instanceof URLSearchParams) {
    if (!Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
    }
    return body.toString();
  }
  throw new TypeError(
    "wpFetch: cuerpo no firmable (FormData, Blob o stream). Las llamadas internas a WordPress van en JSON.",
  );
}

/**
 * ¿Next guardará esta respuesta en su caché de datos? (entonces se firma sin hora, salvo
 * que lleve la identidad de un cliente: `signInternalRequest` la firma con hora igual).
 */
function cacheableRead(method: string, init: WpFetchInit): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (init.cache === "no-store") return false;
  const next = init.next;
  const revalidate = next?.revalidate;
  const hasTags = Array.isArray(next?.tags) && next.tags.length > 0;
  return (
    init.cache === "force-cache" ||
    hasTags ||
    (typeof revalidate === "number" && revalidate > 0)
  );
}

/**
 * `fetch` a una ruta de WordPress (`/wp-json/…`) firmado con la firma interna
 * (`lib/security/internal-secret.ts`). El llamador no puede sustituirla: se descarta
 * cualquier cabecera de la firma, con cualquier capitalización, y se pone la propia,
 * calculada sobre las cabeceras finales (ámbito incluido) y el cuerpo que viaja. Las
 * lecturas que Next cachea se firman sin hora (si no, la caché no acertaría nunca).
 */
export async function wpFetch(path: string, init: WpFetchInit = {}): Promise<Response> {
  const url = `${wpBaseUrl()}${path}`;
  const method = (init.method ?? "GET").toUpperCase();
  // El ámbito (tiendas por host) lo pone el BFF; nunca el llamador.
  const headers: Record<string, string> = {
    ...withoutInternalAuth(init.headers),
    ...scopeHeaders(),
  };
  const body = signableBody(init.body, headers);
  return fetch(url, {
    ...init,
    ...(body !== undefined ? { body: body as BodyInit | null } : {}),
    headers: {
      ...headers,
      ...signInternalRequest({
        method,
        url,
        body,
        headers,
        timed: !cacheableRead(method, init),
      }),
    },
  });
}
