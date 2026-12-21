import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INTERNAL_SECRET_HEADER,
  canonicalInternalRequest,
  hasValidInternalSecret,
  internalSecretHeaders,
  isReadOnlyGraphqlDocument,
  signInternalRequest,
  verifyInternalRequest,
  verifyInternalSignature,
} from "./internal-secret";

// ============================================================================
//  Firma interna BFF ↔ WordPress (y la cabecera antigua, en transición).
//
//  El mu-plugin `hwe-bff-only` solo deja pasar a GraphQL, la Store API y
//  `hwe/v1/auth|consent` a quien llegue firmado (o a WP-CLI). Es una credencial,
//  no una suposición sobre la red, y el secreto ya no viaja.
// ============================================================================

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.HWE_REVALIDATION_SECRET;
});
afterEach(() => {
  if (saved === undefined) delete process.env.HWE_REVALIDATION_SECRET;
  else process.env.HWE_REVALIDATION_SECRET = saved;
});

describe("internalSecretHeaders (obsoleta: el secreto en claro)", () => {
  it("lleva el secreto en X-HWE-Internal-Secret", () => {
    process.env.HWE_REVALIDATION_SECRET = "secreto-de-prueba";

    expect(internalSecretHeaders()).toEqual({
      "X-HWE-Internal-Secret": "secreto-de-prueba",
    });
    expect(INTERNAL_SECRET_HEADER).toBe("X-HWE-Internal-Secret");
  });

  it("recorta los espacios, igual que el mu-plugin al compararlo", () => {
    process.env.HWE_REVALIDATION_SECRET = "  secreto-de-prueba \n";

    expect(internalSecretHeaders()).toEqual({
      "X-HWE-Internal-Secret": "secreto-de-prueba",
    });
  });

  it.each([undefined, "", "   "])(
    "sin secreto (%j) no manda cabecera: WordPress rechazará",
    (value) => {
      if (value === undefined) delete process.env.HWE_REVALIDATION_SECRET;
      else process.env.HWE_REVALIDATION_SECRET = value;

      expect(internalSecretHeaders()).toEqual({});
    },
  );

  it("lee el entorno en cada llamada (no lo congela al importar)", () => {
    process.env.HWE_REVALIDATION_SECRET = "uno";
    expect(internalSecretHeaders()[INTERNAL_SECRET_HEADER]).toBe("uno");

    process.env.HWE_REVALIDATION_SECRET = "dos";
    expect(internalSecretHeaders()[INTERNAL_SECRET_HEADER]).toBe("dos");
  });
});

describe("hasValidInternalSecret con la cabecera antigua (transición)", () => {
  const SECRET = "dummy-ci-revalidation-secret-24-chars";
  const req = (value?: string) =>
    new Request("https://tienda.example/x", {
      headers: value === undefined ? {} : { "X-HWE-Internal-Secret": value },
    });

  beforeEach(() => vi.stubEnv("HWE_REVALIDATION_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());

  it("acepta el secreto exacto", () => {
    expect(hasValidInternalSecret(req(SECRET))).toBe(true);
  });

  it.each([
    ["sin cabecera", undefined],
    ["vacío", ""],
    ["otro valor", "otro-secreto-de-la-misma-longitud-xx"],
    ["un prefijo", SECRET.slice(0, 10)],
  ])("rechaza %s", (_name, value) => {
    expect(hasValidInternalSecret(req(value))).toBe(false);
  });

  it("sin secreto configurado falla cerrado, aunque la cabecera venga vacía", () => {
    vi.stubEnv("HWE_REVALIDATION_SECRET", "");

    expect(hasValidInternalSecret(req(""))).toBe(false);
    expect(hasValidInternalSecret(req("cualquiera"))).toBe(false);
  });
});

// ── La firma ─────────────────────────────────────────────────────────────────

const KEY = "clave-de-vector-0123456789";
const NOW_S = 1767225600;
const NOW = NOW_S * 1000;

function signedRequest(
  url: string,
  init: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    timed?: boolean;
  },
  now = NOW,
): Request {
  const headers = init.headers ?? {};
  return new Request(url, {
    method: init.method ?? "GET",
    body: init.body,
    headers: {
      ...headers,
      ...signInternalRequest({
        method: init.method ?? "GET",
        url,
        body: init.body,
        headers,
        timed: init.timed,
        now,
      }),
    },
  });
}

describe("la firma interna", () => {
  beforeEach(() => vi.stubEnv("HWE_REVALIDATION_SECRET", KEY));
  afterEach(() => vi.unstubAllEnvs());

  it("coincide byte a byte con el vector fijo que comprueba PHPUnit (InternalSignatureTest)", () => {
    const signed = signInternalRequest({
      method: "post",
      url: "http://wp.interno:8080/graphql?lang=es",
      body: '{"query":"query { ok }"}',
      headers: { "X-HWE-Access-User": "7", "X-HWE-Scope": "tienda-b" },
      now: NOW + 999,
      nonce: "00112233445566778899aabbccddeeff",
    });

    expect(signed).toEqual({
      "X-HWE-Timestamp": String(NOW_S),
      "X-HWE-Content-SHA256":
        "637eb1b4954871bd4ce503ac78cd49bb898e80275eaf922791da02aba5cbb121",
      "X-HWE-Nonce": "00112233445566778899aabbccddeeff",
      "X-HWE-Internal-Signature":
        "v1=d494e240e4eb52a15764ed45a25f6cad94a80b6f30560bb811b5563664f54d5c",
    });
    // El mismo vector sin nonce (lo que firman los clientes de antes de la v2.20.1).
    expect(
      createHmac("sha256", KEY)
        .update(
          canonicalInternalRequest({
            method: "post",
            path: "/graphql?lang=es",
            timestamp: String(NOW_S),
            contentSha:
              "637eb1b4954871bd4ce503ac78cd49bb898e80275eaf922791da02aba5cbb121",
            headers: { "X-HWE-Access-User": "7", "X-HWE-Scope": "tienda-b" },
          }),
        )
        .digest("hex"),
    ).toBe("b658019459b8038c4d9cf6e32cdec162ca9af64d1a42e68ca8ccf030699c004e");
    expect(
      signInternalRequest({ url: "http://wp/wp-json/hwe/v1/config", timed: false })[
        "X-HWE-Internal-Signature"
      ],
    ).toBe("v1=7bc5f39c7e8f3d8dbdb58e2ad41966be946363087e7cf8c3c484479e0e83cbde");
    expect(
      canonicalInternalRequest({
        method: "get",
        path: "/x",
        timestamp: null,
        contentSha: "AB",
      }),
    ).toBe(
      "HWE-HMAC-SHA256-V1\nGET\n/x\n-\nab\nx-hwe-access-user:\nx-hwe-scope:\nx-hwe-scope-isolation:",
    );
  });

  it("el secreto no viaja en ninguna cabecera", () => {
    const signed = signInternalRequest({ url: "http://wp/x", body: KEY, now: NOW });

    expect(Object.values(signed).join("\n")).not.toContain(KEY);
  });

  it("sin secreto no firma nada", () => {
    vi.stubEnv("HWE_REVALIDATION_SECRET", " ");

    expect(signInternalRequest({ url: "http://wp/x" })).toEqual({});
  });

  it("una petición firmada pasa, con su cuerpo", () => {
    const request = signedRequest("http://bff/api/revalidate", {
      method: "POST",
      body: "{}",
    });

    expect(verifyInternalSignature(request, "{}", NOW)).toBe("timed");
  });

  it.each([
    ["en el límite hacia atrás", -300, "timed"],
    ["en el límite hacia delante", 300, "timed"],
    ["caducada", -301, null],
    ["del futuro", 301, null],
  ])("ventana de ±5 minutos: %s", (_label, offsetS, expected) => {
    const request = signedRequest("http://bff/x", {}, NOW + offsetS * 1000);

    expect(verifyInternalSignature(request, "", NOW)).toBe(expected);
  });

  it.each<[string, (h: Headers) => void, string | undefined, string]>([
    [
      "sin firma",
      (h) => h.delete("x-hwe-internal-signature"),
      undefined,
      "http://bff/x?a=1",
    ],
    [
      "firma alterada",
      (h) => h.set("x-hwe-internal-signature", `v1=${"0".repeat(64)}`),
      undefined,
      "http://bff/x?a=1",
    ],
    [
      "otra hora",
      (h) => h.set("x-hwe-timestamp", String(NOW_S - 1)),
      undefined,
      "http://bff/x?a=1",
    ],
    [
      "sin hora (degradada)",
      (h) => h.delete("x-hwe-timestamp"),
      undefined,
      "http://bff/x?a=1",
    ],
    [
      "otro resumen de cuerpo",
      (h) => h.set("x-hwe-content-sha256", "a".repeat(64)),
      undefined,
      "http://bff/x?a=1",
    ],
    [
      "otro ámbito",
      (h) => h.set("x-hwe-scope", "tienda-b"),
      undefined,
      "http://bff/x?a=1",
    ],
    [
      "otro usuario de acceso",
      (h) => h.set("x-hwe-access-user", "1"),
      undefined,
      "http://bff/x?a=1",
    ],
    ["otro cuerpo", () => {}, '{"tag":"*"}', "http://bff/x?a=1"],
    ["otra ruta", () => {}, undefined, "http://bff/y?a=1"],
    ["otra consulta", () => {}, undefined, "http://bff/x?a=2"],
  ])("rechaza %s", (_label, tamper, body, url) => {
    const original = signedRequest("http://bff/x?a=1", {
      method: "POST",
      body: '{"tag":"menus"}',
    });
    const headers = new Headers(original.headers);
    tamper(headers);
    const request = new Request(url, {
      method: "POST",
      headers,
      body: body ?? '{"tag":"menus"}',
    });

    expect(verifyInternalSignature(request, body ?? '{"tag":"menus"}', NOW)).toBeNull();
  });

  it("otro método no vale", () => {
    const original = signedRequest("http://bff/x", {});
    const request = new Request("http://bff/x", {
      method: "DELETE",
      headers: original.headers,
    });

    expect(verifyInternalSignature(request, "", NOW)).toBeNull();
  });

  it("cada firma con hora lleva su nonce: dos llamadas iguales en el mismo instante firman distinto", () => {
    const request = { method: "POST", url: "http://wp/graphql", body: "{}", now: NOW };
    const a = signInternalRequest(request);
    const b = signInternalRequest(request);

    expect(a["X-HWE-Nonce"]).toMatch(/^[0-9a-f]{32}$/);
    expect(a["X-HWE-Internal-Signature"]).not.toBe(b["X-HWE-Internal-Signature"]);
    expect(signInternalRequest({ ...request, timed: false })).not.toHaveProperty(
      "X-HWE-Nonce",
    );
  });

  it("el nonce no se puede quitar ni cambiar", () => {
    const original = signedRequest("http://bff/api/revalidate", {
      method: "POST",
      body: "{}",
    });
    expect(verifyInternalSignature(original, "{}", NOW)).toBe("timed");

    for (const nonce of [null, "ffeeddccbbaa99887766554433221100", "no-es-hex"]) {
      const headers = new Headers(original.headers);
      if (nonce === null) headers.delete("X-HWE-Nonce");
      else headers.set("X-HWE-Nonce", nonce);
      const request = new Request(original.url, {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(verifyInternalSignature(request, "{}", NOW)).toBeNull();
    }
  });

  it("la firma «sin hora» se reconoce como tal", () => {
    const request = signedRequest("http://wp/wp-json/hwe/v1/config", { timed: false });

    expect(verifyInternalSignature(request, "", NOW)).toBe("untimed");
  });

  it.each([
    ["X-HWE-Access-User", { "X-HWE-Access-User": "7" }],
    ["Authorization: Bearer", { Authorization: "Bearer jwt" }],
  ])("con la identidad de un cliente (%s) nunca firma sin hora", (_label, headers) => {
    const signed = signInternalRequest({
      method: "GET",
      url: "http://wp/wp-json/hwe/v1/x",
      headers,
      timed: false,
      now: NOW * 1000,
    });

    expect(signed).toHaveProperty("X-HWE-Timestamp", String(NOW));
  });

  it("solo los documentos sin mutaciones ni suscripciones se firman sin hora", () => {
    expect(isReadOnlyGraphqlDocument("query P { products { id } }")).toBe(true);
    expect(isReadOnlyGraphqlDocument("{ ok }")).toBe(true);
    expect(isReadOnlyGraphqlDocument("mutation { a }")).toBe(false);
    expect(isReadOnlyGraphqlDocument("  MUTATION X { a }")).toBe(false);
    expect(isReadOnlyGraphqlDocument("subscription { a }")).toBe(false);
  });
});

describe("rutas que solo llama WordPress", () => {
  beforeEach(() => vi.stubEnv("HWE_REVALIDATION_SECRET", KEY));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("verifyInternalRequest lee el cuerpo de un clon y exige la firma con hora", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const ok = signedRequest("http://bff/api/x", { method: "POST", body: '{"a":1}' });

    expect(await verifyInternalRequest(ok)).toBe(true);
    expect(await ok.text()).toBe('{"a":1}');

    const untimed = signedRequest("http://bff/api/x", { timed: false });
    expect(await verifyInternalRequest(untimed)).toBe(false);
  });

  it("verifyInternalRequest rechaza un cuerpo cambiado", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const original = signedRequest("http://bff/api/x", {
      method: "POST",
      body: '{"a":1}',
    });
    const forged = new Request(original.url, {
      method: "POST",
      headers: original.headers,
      body: '{"a":2}',
    });

    expect(await verifyInternalRequest(forged)).toBe(false);
  });

  it("el proxy (síncrono) acepta la firma con hora sin leer el cuerpo y rechaza la caducada", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    expect(hasValidInternalSecret(signedRequest("http://bff/api/x", {}))).toBe(true);
    expect(
      hasValidInternalSecret(signedRequest("http://bff/api/x", {}, NOW - 600_000)),
    ).toBe(false);
    expect(
      hasValidInternalSecret(signedRequest("http://bff/api/x", { timed: false })),
    ).toBe(false);
  });

  it("una firma inválida no se rescata con la cabecera antigua en la misma petición", () => {
    const original = signedRequest("http://bff/api/x", {}, NOW - 600_000);
    const headers = new Headers(original.headers);
    headers.set(INTERNAL_SECRET_HEADER, KEY);

    expect(hasValidInternalSecret(new Request("http://bff/api/x", { headers }))).toBe(
      false,
    );
  });

  it("HWE_INTERNAL_LEGACY_SECRET=false apaga la cabecera antigua antes de la v2.21.0", async () => {
    const legacy = () =>
      new Request("http://bff/api/x", { headers: { [INTERNAL_SECRET_HEADER]: KEY } });
    expect(hasValidInternalSecret(legacy())).toBe(true);

    vi.stubEnv("HWE_INTERNAL_LEGACY_SECRET", "false");
    expect(hasValidInternalSecret(legacy())).toBe(false);
    expect(await verifyInternalRequest(legacy())).toBe(false);
  });
});
