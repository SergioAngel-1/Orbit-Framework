import "server-only";
import type { InstanceServerRegistry } from "@/lib/instance/types";
import { exampleCartSource } from "./lib/cart-source";
import { exampleSitemapEntries } from "./lib/sitemap-entries";

/**
 * Registro de SERVIDOR del ejemplo (contrato 2.10). Lo importan solo módulos de servidor del
 * núcleo, así que el proveedor importa su lector de forma estática: puede leer WordPress con
 * código `server-only` sin entrar en el bundle del cliente (que sí incluye `registry.ts`).
 *
 * El núcleo llama al proveedor al servir su segmento, con la caché de datos y la etiqueta
 * `example` (una revalidación de `example` lo refresca).
 */
export const instanceServerRegistry: InstanceServerRegistry = {
  sitemap: {
    dynamic: [
      {
        id: "example",
        segment: "paginas",
        tags: ["example"],
        load: exampleSitemapEntries,
      },
    ],
  },
  // Módulo `abandoned-carts` (contrato 2.11): solo se llama con el módulo encendido.
  cartSource: exampleCartSource,
};
