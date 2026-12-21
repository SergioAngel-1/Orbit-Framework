import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyInternalSignature } from "@/lib/security/internal-secret";
import { wpBaseUrl, wpFetch, wpGraphqlUrl, wpIsConfigured } from "./internal-fetch";

// ============================================================================
//  Cliente de las llamadas del BFF a WordPress (todas menos GraphQL, wc/v3 y la
//  Store API, que tienen su propio cliente). Existe para que NINGUNA llamada
//  salga sin la firma interna: con `hwe-bff-only` activo, una que se olvidara
//  recibiría un 404 de WordPress.
// ============================================================================

const saved = {
  url: process.env.WORDPRESS_INTERNAL_API_URL,
  secret: process.env.HWE_REVALIDATION_SECRET,
};
let fetchMock: ReturnType<typeof vi.fn>;

/** Cabeceras enviadas en la llamada `call`. */
function sent(call = 0): Record<string, string> {
  return (fetchMock.mock.calls[call]![1] as RequestInit).headers as Record<
    string,
    string
  >;
}

/** Verifica la firma de la llamada `call` sobre lo que de verdad se envió. */
function verify(call = 0): "timed" | "untimed" | null {
  const [url, init] = fetchMock.mock.calls[call]! as [string, RequestInit];
  const request = new Request(url, {
    method: init.method ?? "GET",
    headers: init.headers as HeadersInit,
  });
  return verifyInternalSignature(request, (init.body as string | undefined) ?? "");
}

beforeEach(() => {
  process.env.WORDPRESS_INTERNAL_API_URL = "http://wp.interno:8080/graphql";
  process.env.HWE_REVALIDATION_SECRET = "secreto-de-prueba";
  fetchMock = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [key, value] of [
    ["WORDPRESS_INTERNAL_API_URL", saved.url],
    ["HWE_REVALIDATION_SECRET", saved.secret],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("URLs", () => {
  it("la base es WORDPRESS_INTERNAL_API_URL sin /graphql y sin barra final", () => {
    expect(wpGraphqlUrl()).toBe("http://wp.interno:8080/graphql");
    expect(wpBaseUrl()).toBe("http://wp.interno:8080");
    expect(wpIsConfigured()).toBe(true);

    process.env.WORDPRESS_INTERNAL_API_URL = "http://wp.interno:8080/graphql/";
    expect(wpGraphqlUrl()).toBe("http://wp.interno:8080/graphql");
    expect(wpBaseUrl()).toBe("http://wp.interno:8080");
  });

  it("sin variable, usa el servicio de la red de Docker", () => {
    delete process.env.WORDPRESS_INTERNAL_API_URL;
    expect(wpIsConfigured()).toBe(false);

    expect(wpBaseUrl()).toBe("http://wordpress:80");
    expect(wpGraphqlUrl()).toBe("http://wordpress:80/graphql");
  });
});

describe("wpFetch", () => {
  it("llama a la base de WordPress + la ruta", async () => {
    await wpFetch("/wp-json/hwe/v1/auth/me");

    expect(fetchMock.mock.calls[0]![0]).toBe(
      "http://wp.interno:8080/wp-json/hwe/v1/auth/me",
    );
  });

  it("firma SIEMPRE la llamada, conserva el resto de cabeceras y el secreto no viaja", async () => {
    await wpFetch("/wp-json/hwe/v1/auth/me", {
      headers: { Authorization: "Bearer jwt", "Content-Type": "application/json" },
    });

    const headers = sent();
    expect(headers).toMatchObject({
      Authorization: "Bearer jwt",
      "Content-Type": "application/json",
    });
    expect(headers["X-HWE-Internal-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(headers["X-HWE-Timestamp"]).toMatch(/^\d+$/);
    expect(Object.keys(headers)).not.toContain("X-HWE-Internal-Secret");
    expect(Object.values(headers).join("\n")).not.toContain("secreto-de-prueba");
    expect(verify()).toBe("timed");
  });

  it("sin cabeceras propias también la firma", async () => {
    await wpFetch("/wp-json/hwe/v1/config");

    expect(verify()).toBe("timed");
  });

  it.each([
    "X-HWE-Internal-Secret",
    "x-hwe-internal-secret",
    "X-Hwe-Internal-SECRET",
    "X-HWE-Internal-Signature",
    "x-hwe-timestamp",
    "X-HWE-Content-SHA256",
  ])(
    "el llamador no puede imponer cabeceras de la firma con ninguna grafía (%s)",
    async (name) => {
      await wpFetch("/wp-json/hwe/v1/auth/me", { headers: { [name]: "otro" } });

      expect(Object.values(sent())).not.toContain("otro");
      expect(verify()).toBe("timed");
    },
  );

  it("acepta las cabeceras como Headers o lista de pares", async () => {
    await wpFetch("/a", { headers: new Headers({ Authorization: "Bearer x" }) });
    await wpFetch("/b", { headers: [["Authorization", "Bearer y"]] });

    expect(Object.values(sent(0))).toContain("Bearer x");
    expect(Object.values(sent(1))).toContain("Bearer y");
    expect(verify(0)).toBe("timed");
    expect(verify(1)).toBe("timed");
  });

  it("firma el cuerpo y la consulta que viajan", async () => {
    await wpFetch("/wp-json/hwe/v1/contact?lang=es", {
      method: "POST",
      body: JSON.stringify({ name: "Ana" }),
    });

    expect(verify()).toBe("timed");
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    const forged = new Request(url, {
      method: "POST",
      headers: init.headers as HeadersInit,
    });
    expect(verifyInternalSignature(forged, JSON.stringify({ name: "Eva" }))).toBeNull();
  });

  it("firma un URLSearchParams como texto y le pone su Content-Type", async () => {
    await wpFetch("/wp-json/hwe/v1/x", {
      method: "POST",
      body: new URLSearchParams({ a: "1" }),
    });

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.body).toBe("a=1");
    expect(sent()["Content-Type"]).toMatch(/^application\/x-www-form-urlencoded/);
    expect(verify()).toBe("timed");
  });

  it("rechaza un cuerpo que no se puede firmar (FormData)", async () => {
    await expect(
      wpFetch("/wp-json/hwe/v1/x", { method: "POST", body: new FormData() }),
    ).rejects.toThrow(/no firmable/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("una lectura que Next cachea va sin hora: dos llamadas, cabeceras idénticas (misma clave de caché)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
      await wpFetch("/wp-json/hwe/v1/config", {
        next: { revalidate: 300, tags: ["site-config"] },
      });
      vi.setSystemTime(new Date("2026-12-21T10:07:00Z"));
      await wpFetch("/wp-json/hwe/v1/config", {
        next: { revalidate: 300, tags: ["site-config"] },
      });
    } finally {
      vi.useRealTimers();
    }

    expect(sent(0)).toEqual(sent(1));
    expect(sent(0)).not.toHaveProperty("X-HWE-Timestamp");
    expect(verify(0)).toBe("untimed");
  });

  it.each([
    ["no-store", { cache: "no-store" as const, next: { revalidate: 300 } }],
    ["POST con caché", { method: "POST", next: { revalidate: 300 } }],
    ["sin caché declarada", {}],
    ["revalidate: 0", { next: { revalidate: 0 } }],
  ])("lo demás va con hora (%s)", async (_label, init) => {
    await wpFetch("/wp-json/hwe/v1/payments/credentials", init);

    expect(verify()).toBe("timed");
  });

  it.each([
    ["usuario de acceso", { "X-HWE-Access-User": "7" }],
    ["JWT del cliente", { authorization: "Bearer abc.def.ghi" }],
  ])(
    "una lectura cacheable con la identidad de un cliente va con hora (%s)",
    async (_label, headers) => {
      await wpFetch("/wp-json/wc/v3/products", {
        headers,
        next: { revalidate: 300, tags: ["products"] },
      });

      expect(sent()).toHaveProperty("X-HWE-Timestamp");
      expect(verify()).toBe("timed");
    },
  );

  it("las claves de Woo (Basic) no son la identidad de un cliente: la lectura sigue sin hora", async () => {
    await wpFetch("/wp-json/wc/v3/products", {
      headers: { Authorization: "Basic Y2s6Y3M=" },
      next: { revalidate: 300, tags: ["products"] },
    });

    expect(verify()).toBe("untimed");
  });

  it("reenvía el resto de opciones (método, cuerpo, caché de Next, señal)", async () => {
    const signal = new AbortController().signal;

    await wpFetch("/wp-json/hwe/v1/config", {
      method: "POST",
      body: "{}",
      cache: "no-store",
      signal,
      next: { revalidate: 300, tags: ["site-config"] },
    });

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: "POST",
      body: "{}",
      cache: "no-store",
      signal,
      next: { revalidate: 300, tags: ["site-config"] },
    });
  });

  it("sin secreto configurado, la llamada sale igualmente (sin firma)", async () => {
    delete process.env.HWE_REVALIDATION_SECRET;

    await wpFetch("/wp-json/hwe/v1/config", {
      headers: { Accept: "application/json" },
    });

    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toEqual({
      Accept: "application/json",
    });
  });
});
