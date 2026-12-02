// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useScrubQueryParams } from "./use-scrub-query-params";

describe("useScrubQueryParams", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("quita el parámetro de la URL y conserva el resto", () => {
    window.history.replaceState(null, "", "/verify-email?token=abc&lang=es");
    renderHook(() => useScrubQueryParams(["token"]));
    expect(window.location.search).toBe("?lang=es");
  });

  it("no toca el historial si el parámetro no está", () => {
    window.history.replaceState(null, "", "/verify-email?lang=es");
    const spy = vi.spyOn(window.history, "replaceState");
    renderHook(() => useScrubQueryParams(["token"]));
    expect(spy).not.toHaveBeenCalled();
  });

  it("llama a replaceState con data null, nunca con la marca __NA del App Router", () => {
    // Con la marca, el App Router da la llamada por suya y no actualiza su URL
    // canónica: el siguiente `router.refresh()` repone el parámetro en la URL.
    window.history.replaceState({ __NA: true }, "", "/verify-email?token=abc");
    const spy = vi.spyOn(window.history, "replaceState");
    renderHook(() => useScrubQueryParams(["token"]));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBeNull();
  });
});
