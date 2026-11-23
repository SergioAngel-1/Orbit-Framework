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
  it("parsea un DSN de la nube con host, clave y proyecto", () => {
    expect(parseSentryDsn(DSN)).toEqual({
      protocol: "https",
      publicKey: KEY,
      host: "o0.ingest.us.sentry.io",
      projectId: "1234567",
    });
  });

  it("acepta la forma con barra final y hosts autoalojados", () => {
    expect(parseSentryDsn(`${DSN}/`)?.projectId).toBe("1234567");
    expect(parseSentryDsn(`https://${KEY}@sentry.example.com/7`)?.host).toBe(
      "sentry.example.com",
    );
  });

  it("rechaza lo que no es un DSN de Sentry", () => {
    for (const value of [
      "",
      "https://sentry.io/settings/",
      "http://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/1",
      "https://corta@o0.ingest.us.sentry.io/1",
      `https://${KEY}@o0.ingest.us.sentry.io/abc`,
      `https://${KEY}@sinpunto/1`,
      `${DSN}?x=1`,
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
