// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as SentryBrowser from "@sentry/browser";
import { beforeBreadcrumb, beforeSend, beforeSendTransaction } from "./sentry-privacy";

// ============================================================================
//  El SDK REAL del navegador (`@sentry/browser`, el que `@sentry/nextjs` usa en el
//  cliente) no escribe cookies ni almacenamiento con nuestra configuración.
//
//  Revisado en el código del SDK instalado (`node_modules/@sentry/*/build`): solo
//  escriben almacenamiento `linkedTraces.js` (`linkPreviousTrace:
//  "session-storage"`), `transports/offline.js` (IndexedDB) y Replay
//  (`sessionStorage`). Aquí se arranca el SDK con trazas al 100 % para recorrer
//  también el camino de `browserTracingIntegration`, y un control negativo
//  demuestra que la prueba detectaría una escritura.
// ============================================================================

const DSN = "https://0123456789abcdef0123456789abcdef@o0.ingest.us.sentry.io/1234567";

function fakeTransport() {
  return SentryBrowser.createTransport(
    { recordDroppedEvent: () => undefined },
    async () => ({ statusCode: 200 }),
  );
}

/**
 * Almacenamiento en memoria que registra cada escritura. Se instala en
 * `globalThis` porque Node trae su propio `localStorage` global, que en el
 * entorno jsdom de Vitest tapa al de jsdom.
 */
class RecordingStorage {
  private readonly data = new Map<string, string>();
  writes = 0;
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.writes++;
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.writes++;
    this.data.delete(key);
  }
  clear() {
    this.data.clear();
  }
}

let local: RecordingStorage;
let session: RecordingStorage;
let indexedDbTouched = false;
let cookieWrites = 0;

function storageSnapshot() {
  return {
    localWrites: local.writes,
    sessionWrites: session.writes,
    indexedDb: indexedDbTouched,
    cookieWrites,
  };
}

async function exercise(linkPreviousTrace: "off" | "in-memory" | "session-storage") {
  SentryBrowser.init({
    dsn: DSN,
    tunnel: "/monitoring",
    sendDefaultPii: false,
    tracesSampleRate: 1,
    transport: fakeTransport,
    integrations: [SentryBrowser.browserTracingIntegration({ linkPreviousTrace })],
    beforeSend,
    beforeSendTransaction,
    beforeBreadcrumb,
  });
  SentryBrowser.startSpan(
    { name: "/checkout", op: "navigation", forceTransaction: true },
    () => {
      SentryBrowser.captureException(new Error("fallo de prueba"));
    },
  );
  await SentryBrowser.flush(1000);
}

describe("SDK de Sentry en el navegador: sin cookies ni almacenamiento", () => {
  beforeEach(() => {
    local = new RecordingStorage();
    session = new RecordingStorage();
    indexedDbTouched = false;
    cookieWrites = 0;
    Object.defineProperty(globalThis, "localStorage", {
      value: local,
      configurable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: session,
      configurable: true,
    });
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      get() {
        indexedDbTouched = true;
        return undefined;
      },
    });
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => "",
      set: () => {
        cookieWrites++;
      },
    });
  });

  afterEach(async () => {
    await SentryBrowser.close();
  });

  it("con linkPreviousTrace «off» no crea cookies, localStorage ni sessionStorage", async () => {
    await exercise("off");
    expect(storageSnapshot()).toEqual({
      localWrites: 0,
      sessionWrites: 0,
      indexedDb: false,
      cookieWrites: 0,
    });
  });

  it("control: con «session-storage» el SDK sí escribe (la prueba lo detectaría)", async () => {
    await exercise("session-storage");
    expect(session.writes).toBeGreaterThan(0);
  });
});
