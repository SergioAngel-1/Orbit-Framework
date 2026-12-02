"use client";
import { useEffect } from "react";

/**
 * Quita de la URL (sin navegar) los parámetros sensibles, p. ej. el token de
 * verificación: que no queden en el historial ni lleguen a las analíticas
 * (que leen `location.href`). Quien los necesite debe leerlos ANTES, en estado.
 *
 * El `data` de `replaceState` es `null` a propósito. El App Router parchea
 * `history.replaceState` y, si el `data` trae su marca (`__NA`, que lleva
 * `window.history.state`), da la llamada por suya y NO actualiza su URL
 * canónica: el siguiente `router.refresh()` pide y repone la URL original, con
 * el parámetro. Con `null` lo trata como una llamada externa, sincroniza su
 * estado y le copia por su cuenta la marca y el árbol.
 */
export function useScrubQueryParams(names: readonly string[]): void {
  const key = names.join(",");
  useEffect(() => {
    const url = new URL(window.location.href);
    let changed = false;
    for (const name of key.split(",")) {
      if (url.searchParams.has(name)) {
        url.searchParams.delete(name);
        changed = true;
      }
    }
    if (changed) window.history.replaceState(null, "", url.toString());
  }, [key]);
}
