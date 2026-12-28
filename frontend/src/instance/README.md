# `src/instance/` — el código de TU instancia (frontend)

Esta carpeta es **tuya**. El framework nunca la toca: puedes actualizar el núcleo sin
conflictos en nada de lo que pongas aquí.

## Qué va aquí

| Ruta | Para qué |
|---|---|
| `registry.ts` | El registro de la instancia. Es el **único** módulo de esta carpeta que el núcleo importa (ver `InstanceRegistry` en `src/lib/instance/types.ts`). Rellena sus campos según necesites: `publicPaths` para servir las rutas internas con tramos propios (`/products` → `/productos`), `entityPaths` para la ruta pública de la ficha y la categoría con marcadores (`/shop/{category}/{slug}`), `redirects` (301/302 o `gone: true` → 410, con la página de `goneResponse`) para las URL de la web anterior, `timeZone` para la zona horaria de la tienda, `clientNamespaces` para los namespaces de mensajes que leen tus Client Components, `revalidationTags` para tags ISR… |
| `registry.server.ts` | El registro de **servidor** (`instanceServerRegistry`, tipo `InstanceServerRegistry`): lo que solo puede ejecutarse en el servidor, hoy los proveedores dinámicos del sitemap (`sitemap.dynamic`, fichas del CMS sin redesplegar) y el origen de los carritos (`cartSource`, módulo `abandoned-carts`). Lleva `import "server-only"` y solo lo importan módulos de servidor del núcleo. `registry.ts` acaba en el bundle del cliente: nada que lea WordPress puede ir allí, ni con un `import()` perezoso. |
| `config.d.ts` | Ejemplo (comentado) de cómo ampliar `InstanceConfig` con tus ajustes, para que `SiteConfig.instance` quede tipado. |
| `lib/` | El dominio de tu instancia (fetchers, formato, validación…). Solo lo usa tu propio código: el núcleo nunca lo importa. |

## La frontera (qué no hacer)

- El núcleo (`src/lib/**`, `src/app/api/**`, `src/proxy.ts`, `src/components/ui/**`)
  **no puede** importar `@/components/**` (salvo `ui/`) ni `@/instance/**` (salvo
  `@/instance/registry`). Lo impone la regla ESLint «Frontera núcleo/instancia»:
  si tu código necesita algo del núcleo, el núcleo debe exponerlo en `lib/`, no
  al revés.
- Nadie salvo el núcleo de servidor importa `registry.server.ts` (regla «Registro de servidor»
  de ESLint), y `registry.ts` no puede alcanzar ningún módulo `server-only`
  (`tests/unit/instance-registry-client-graph.test.ts`).
- `InstanceRegistry` son **solo datos**, nunca componentes de React. Las secciones
  únicas, los presets o los campos de producto se *declaran* aquí; el *mapa* de clave
  a componente vive en tus vistas.

## Ejemplo completo

`examples/instance-minimal/` replica esta carpeta (y la de backend) con un campo, un
tag de revalidación y una vista. Copia de ahí para empezar.
