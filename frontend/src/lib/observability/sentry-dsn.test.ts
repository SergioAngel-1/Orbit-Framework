import { describe, expect, it } from "vitest";
import {
  isSameSentryProject,
  isValidSentryDsn,
  parseSentryDsn,
  sentryEnvelopeEndpoint,
} from "./sentry-dsn";

const KEY = "0123456789abcdef0123456789abcdef";
const DSN = `https://${KEY}@o0.ingest.us.sentry.io/1234567`;

describe("sentry-dsn", () => {
  it("admite los ids largos de organización y proyecto de sentry.io (16 cifras)", () => {
    const dsn = `https://${KEY}@o4500000000000000.ingest.us.sentry.io/4500000000000001`;
    expect(parseSentryDsn(dsn)?.projectId).toBe("4500000000000001");
    expect(parseSentryDsn(dsn, { saasOnly: true })?.host).toBe(
      "o4500000000000000.ingest.us.sentry.io",
    );
  });

  it("parsea un DSN de la nube con host, clave y proyecto", () => {
    expect(parseSentryDsn(DSN)).toEqual({
      protocol: "https",
      publicKey: KEY,
      host: "o0.ingest.us.sentry.io",
      path: "",
      projectId: "1234567",
    });
  });

  it("DSN de entorno (tolerante): autoalojado con http, puerto y clave no hexadecimal", () => {
    expect(parseSentryDsn("http://clave@sentry.interno:9000/2")).toEqual({
      protocol: "http",
      publicKey: "clave",
      host: "sentry.interno:9000",
      path: "",
      projectId: "2",
    });
    expect(
      parseSentryDsn("https://mi-clave_Propia@sentry.example.com/sentry/7"),
    ).toEqual({
      protocol: "https",
      publicKey: "mi-clave_Propia",
      host: "sentry.example.com",
      path: "/sentry",
      projectId: "7",
    });
    // Formato antiguo con clave secreta: se acepta y se ignora la secreta.
    expect(
      parseSentryDsn("https://publica:secreta@sentry.example.com/3")?.publicKey,
    ).toBe("publica");
  });

  it("el endpoint de un autoalojado conserva esquema, puerto y prefijo", () => {
    expect(
      sentryEnvelopeEndpoint(parseSentryDsn("http://clave@sentry.interno:9000/2")!),
    ).toBe("http://sentry.interno:9000/api/2/envelope/");
    expect(
      sentryEnvelopeEndpoint(parseSentryDsn("https://k@sentry.example.com/sentry/7")!),
    ).toBe("https://sentry.example.com/sentry/api/7/envelope/");
  });

  it("saasOnly (CMS) rechaza lo que el entorno sí admite", () => {
    for (const value of [
      "http://clave@sentry.interno:9000/2",
      `http://${KEY}@o0.ingest.us.sentry.io/1`,
      "https://corta@o0.ingest.us.sentry.io/1",
      `https://${KEY}@o0.ingest.us.sentry.io/prefijo/1`,
      `https://${KEY}:secreta@o0.ingest.us.sentry.io/1`,
    ]) {
      expect(isValidSentryDsn(value)).toBe(true);
      expect(isValidSentryDsn(value, { saasOnly: true })).toBe(false);
    }
  });

  it("acepta la forma con barra final y hosts autoalojados", () => {
    expect(parseSentryDsn(`${DSN}/`)?.projectId).toBe("1234567");
    expect(parseSentryDsn(`https://${KEY}@sentry.example.com/7`)?.host).toBe(
      "sentry.example.com",
    );
  });

  it("rechaza lo que no es un DSN, ni siquiera con la forma tolerante", () => {
    for (const value of [
      "",
      "no-es-un-dsn",
      "https://sentry.io/settings/",
      `ftp://${KEY}@o0.ingest.us.sentry.io/1`,
      `https://${KEY}@o0.ingest.us.sentry.io/abc`,
      `https://${KEY}@o0.ingest.us.sentry.io/`,
      `${DSN}?x=1`,
      `${DSN}?`,
      `${DSN}#x`,
      null,
      undefined,
      42,
    ]) {
      expect(isValidSentryDsn(value)).toBe(false);
    }
  });

  it("compara host y proyecto (no la clave) y normaliza el puerto 443", () => {
    const a = parseSentryDsn(DSN)!;
    const b = parseSentryDsn(`https://${KEY}@o0.ingest.us.sentry.io:443/1234567`)!;
    const otherProject = parseSentryDsn(`https://${KEY}@o0.ingest.us.sentry.io/99`)!;
    const otherHost = parseSentryDsn(`https://${KEY}@evil.example.com/1234567`)!;

    expect(isSameSentryProject(a, b)).toBe(true);
    expect(isSameSentryProject(a, otherProject)).toBe(false);
    expect(isSameSentryProject(a, otherHost)).toBe(false);
  });

  it("construye el endpoint de envelopes del proyecto", () => {
    expect(sentryEnvelopeEndpoint(parseSentryDsn(DSN)!)).toBe(
      "https://o0.ingest.us.sentry.io/api/1234567/envelope/",
    );
  });

  it("con saasOnly solo acepta sentry.io y sus subdominios, sin puerto", () => {
    expect(isValidSentryDsn(DSN, { saasOnly: true })).toBe(true);
    expect(isValidSentryDsn(`https://${KEY}@sentry.io/1`, { saasOnly: true })).toBe(
      true,
    );
    expect(
      isValidSentryDsn(`https://${KEY}@o1.ingest.de.sentry.io/1`, { saasOnly: true }),
    ).toBe(true);
    for (const value of [
      `https://${KEY}@sentry.example.com/7`,
      `https://${KEY}@sentry.io.example.com/7`,
      `https://${KEY}@evilsentry.io/7`,
      `https://${KEY}@10.0.0.5.nip.io/7`,
      `https://${KEY}@o0.ingest.sentry.io:8443/7`,
    ]) {
      expect(isValidSentryDsn(value, { saasOnly: true })).toBe(false);
    }
  });
});
