import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchGraphQL, GraphQLClientError, operationName } from "@/lib/graphql-client";

const logger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({ logger }));

const QUERY = "query { __typename }";

function mockFetchOnce(
  response: Partial<Response> & { jsonBody?: unknown; textBody?: string },
) {
  const { jsonBody, textBody, ...rest } = response;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => jsonBody,
      text: async () => textBody ?? "",
      ...rest,
    } as Response),
  );
}

describe("fetchGraphQL — errores tipados", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("devuelve data en el caso feliz", async () => {
    mockFetchOnce({ jsonBody: { data: { __typename: "RootQuery" } } });
    await expect(fetchGraphQL(QUERY)).resolves.toEqual({ __typename: "RootQuery" });
  });

  it("lanza kind=http con status cuando la respuesta no es OK", async () => {
    mockFetchOnce({
      ok: false,
      status: 502,
      statusText: "Bad Gateway",
      textBody: "upstream",
    });
    const err = (await fetchGraphQL(QUERY).catch((e) => e)) as GraphQLClientError;
    expect(err).toBeInstanceOf(GraphQLClientError);
    expect(err.kind).toBe("http");
    expect(err.status).toBe(502);
  });

  it("lanza kind=graphql con los errores originales", async () => {
    mockFetchOnce({
      jsonBody: { errors: [{ message: "Cannot query field X" }, { message: "Otro" }] },
    });
    const err = (await fetchGraphQL(QUERY).catch((e) => e)) as GraphQLClientError;
    expect(err).toBeInstanceOf(GraphQLClientError);
    expect(err.kind).toBe("graphql");
    expect(err.errors).toHaveLength(2);
    expect(err.message).toContain("Cannot query field X");
  });

  it("lanza kind=empty si no hay data ni errors", async () => {
    mockFetchOnce({ jsonBody: {} });
    const err = (await fetchGraphQL(QUERY).catch((e) => e)) as GraphQLClientError;
    expect(err).toBeInstanceOf(GraphQLClientError);
    expect(err.kind).toBe("empty");
  });

  it("lanza kind=network cuando fetch revienta", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const err = (await fetchGraphQL(QUERY).catch((e) => e)) as GraphQLClientError;
    expect(err).toBeInstanceOf(GraphQLClientError);
    expect(err.kind).toBe("network");
  });
});

describe("fetchGraphQL — plazo y reintentos", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const ok = (data: unknown) =>
    ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ data }),
      text: async () => "",
    }) as unknown as Response;
  const http = (status: number) =>
    ({
      ok: false,
      status,
      statusText: "x",
      json: async () => ({}),
      text: async () => "",
    }) as unknown as Response;

  /** Ejecuta `fetchGraphQL` dejando correr las esperas del backoff. */
  async function run(query = QUERY) {
    const pending = fetchGraphQL(query).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    return pending;
  }

  it("reintenta un 5xx y devuelve el dato del segundo intento", async () => {
    const fn = vi
      .fn()
      .mockResolvedValueOnce(http(503))
      .mockResolvedValueOnce(ok({ a: 1 }));
    vi.stubGlobal("fetch", fn);

    expect(await run()).toEqual({ a: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("agota los 3 intentos ante un 5xx persistente", async () => {
    const fn = vi.fn().mockResolvedValue(http(502));
    vi.stubGlobal("fetch", fn);

    const err = (await run()) as GraphQLClientError;

    expect(err.kind).toBe("http");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("un 4xx y un error de GraphQL son deterministas: un solo intento", async () => {
    const fn = vi.fn().mockResolvedValue(http(404));
    vi.stubGlobal("fetch", fn);
    await run();
    expect(fn).toHaveBeenCalledTimes(1);

    const gql = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ errors: [{ message: "mal" }] }),
    } as unknown as Response);
    vi.stubGlobal("fetch", gql);
    await run();
    expect(gql).toHaveBeenCalledTimes(1);
  });

  it("un 500 con `errors` en el cuerpo es kind=graphql y no se reintenta", async () => {
    // WordPress (graphql-protection.php) responde 500 a una lectura con `errors` para que
    // la Data Cache de Next no la guarde; el cliente sigue viéndola como error de GraphQL.
    const body = JSON.stringify({ errors: [{ message: "No product ID was found" }] });
    const fn = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: async () => JSON.parse(body),
      text: async () => body,
    } as unknown as Response);
    vi.stubGlobal("fetch", fn);

    const err = (await run()) as GraphQLClientError;

    expect(err.kind).toBe("graphql");
    expect(err.status).toBe(500);
    expect(err.errors).toEqual([{ message: "No product ID was found" }]);
    expect(err.message).toContain("No product ID was found");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("una mutation no se reintenta: pudo aplicarse aunque la respuesta fallara", async () => {
    const fn = vi.fn().mockResolvedValue(http(503));
    vi.stubGlobal("fetch", fn);

    await run("mutation { x }");

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("cada intento lleva su propio plazo (AbortSignal)", async () => {
    const fn = vi.fn().mockResolvedValueOnce(http(503)).mockResolvedValueOnce(ok({}));
    vi.stubGlobal("fetch", fn);

    await run();

    const first = (fn.mock.calls[0]![1] as RequestInit).signal;
    const second = (fn.mock.calls[1]![1] as RequestInit).signal;
    expect(first).toBeInstanceOf(AbortSignal);
    expect(second).toBeInstanceOf(AbortSignal);
    expect(second).not.toBe(first);
  });

  it("un plazo vencido es kind=timeout y se reintenta", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const fn = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal("fetch", fn);

    const err = (await run()) as GraphQLClientError;

    expect(err.kind).toBe("timeout");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("GRAPHQL_TIMEOUT_MS fija el plazo; un valor inservible cae al de 10 s", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({})));

    vi.stubEnv("GRAPHQL_TIMEOUT_MS", "2500");
    await run();
    expect(spy).toHaveBeenLastCalledWith(2500);

    vi.stubEnv("GRAPHQL_TIMEOUT_MS", "abc");
    await run();
    expect(spy).toHaveBeenLastCalledWith(10_000);
  });
});

describe("fetchGraphQL — los fallos no son silenciosos", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    logger.warn.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("un fallo definitivo se registra una vez, con la operación y el tipo de fallo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ errors: [{ message: "Cannot query field X" }] }),
        text: async () => "",
      } as unknown as Response),
    );

    await fetchGraphQL("query ProductBySlug($slug: ID!) { product { id } }").catch(
      () => undefined,
    );

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "graphql.request_failed",
        operation: "ProductBySlug",
        kind: "graphql",
        attempts: 1,
      }),
      expect.any(String),
    );
  });

  it("un éxito no registra nada", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ data: { a: 1 } }),
        text: async () => "",
      } as unknown as Response),
    );

    await fetchGraphQL(QUERY);

    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("operationName", () => {
  it("lee el nombre de la query o de la mutation", () => {
    expect(operationName("query Foo { a }")).toBe("Foo");
    expect(operationName("  mutation   Bar($x: Int) { b }")).toBe("Bar");
  });

  it("una operación anónima no tiene nombre", () => {
    expect(operationName("query { a }")).toBe("anonymous");
    expect(operationName("{ a }")).toBe("anonymous");
  });
});

describe("fetchGraphQL — firma con o sin hora", () => {
  const saved = process.env.HWE_REVALIDATION_SECRET;
  beforeEach(() => {
    process.env.HWE_REVALIDATION_SECRET = "secreto-de-prueba";
    mockFetchOnce({ jsonBody: { data: { __typename: "RootQuery" } } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (saved === undefined) delete process.env.HWE_REVALIDATION_SECRET;
    else process.env.HWE_REVALIDATION_SECRET = saved;
  });

  function sentHeaders(): Record<string, string> {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    return (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<
      string,
      string
    >;
  }

  it("una lectura pública cacheable va sin hora (la caché de Next acierta)", async () => {
    await fetchGraphQL(QUERY, { revalidate: 300, tags: ["products"] });

    expect(sentHeaders()).not.toHaveProperty("X-HWE-Timestamp");
  });

  it("con el JWT de un cliente va con hora aunque sea cacheable", async () => {
    await fetchGraphQL(QUERY, {
      revalidate: 300,
      tags: ["products"],
      authToken: "jwt",
    });

    expect(sentHeaders()).toHaveProperty("X-HWE-Timestamp");
  });
});
