import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ============================================================================
//  Caddyfile: las rutas de comercio de WordPress no se exponen al navegador.
//
//  Caddy proxyaba `/wp-json/*` entero, así que `/wp-json/wc/store/v1/cart`
//  respondía 200 con el carrito y los métodos de pago, y `/wp-json/wc/v3/*`
//  quedaba a un paso de las claves de consumidor: se podía operar carrito y
//  checkout saltándose el Origin, el CSRF, el rate-limit y la sesión del BFF. El
//  navegador debe pasar SIEMPRE por el BFF (que habla con WordPress por la red
//  interna de Docker, sin pasar por Caddy).
//
//  En Caddy gana el PRIMER `handle` que casa, así que los dos bloques de bloqueo
//  deben ir ANTES del genérico `/wp-json/*`. Un reordenamiento inocente los
//  dejaría inertes sin que nada falle: de ahí este test.
// ============================================================================

const caddyfile = readFileSync(
  fileURLToPath(new URL("../../../Caddyfile", import.meta.url)),
  "utf8",
);

/** Texto sin comentarios (las líneas `# …` mencionan estas rutas y no cuentan). */
const code = caddyfile
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .join("\n");

/** Cuerpo del bloque `handle <matcher> { … }`, o undefined si no existe. */
function handleBlock(matcher: string): string | undefined {
  const start = code.indexOf(`handle ${matcher} {`);
  if (start === -1) return undefined;
  return code.slice(start, code.indexOf("}", start) + 1);
}

describe("Caddyfile: wc/store y wc/v3 cerrados", () => {
  it.each(["/wp-json/wc/store/*", "/wp-json/wc/v3/*"])(
    "%s responde 404 y no se proxya",
    (matcher) => {
      const block = handleBlock(matcher);

      expect(block, `falta el bloque handle ${matcher}`).toBeDefined();
      expect(block).toContain('respond "Not Found" 404');
      expect(block).not.toContain("reverse_proxy");
    },
  );

  it.each(["/wp-json/wc/store/*", "/wp-json/wc/v3/*"])(
    "%s va ANTES del genérico /wp-json/* (en Caddy gana el primero que casa)",
    (matcher) => {
      const blocked = code.indexOf(`handle ${matcher} {`);
      const generic = code.indexOf("handle /wp-json/* {");

      expect(blocked).toBeGreaterThanOrEqual(0);
      expect(generic).toBeGreaterThanOrEqual(0);
      expect(blocked).toBeLessThan(generic);
    },
  );

  it("el resto de /wp-json/* sigue abierto: /wp-admin lo necesita (editor de bloques)", () => {
    const generic = handleBlock("/wp-json/*");

    expect(generic).toBeDefined();
    expect(generic).toContain("reverse_proxy wordpress:80");
  });

  it("no hay ningún otro camino hacia las rutas de comercio", () => {
    // Ningún handle proxya `/wp-json/wc*` ni `/?rest_route=` (los parámetros de
    // consulta los cierra hwe-bff-only en WordPress; ver tarea 18).
    const proxiedWc = code.match(
      /handle\s+\/wp-json\/wc[^\s]*\s*\{[^}]*reverse_proxy/g,
    );

    expect(proxiedWc).toBeNull();
  });
});

// ============================================================================
//  Cabeceras de seguridad en las rutas que Caddy sirve DIRECTO desde WordPress.
//
//  /wp-admin/*, /wp-login.php, /wp-json/* y /wp-content/* no pasan por Next.js, así
//  que nunca recibían las cabeceras que `next.config.mjs` manda para el frontend.
//  HSTS, X-Content-Type-Options y Referrer-Policy van a nivel de sitio con el MISMO
//  valor que Next (duplicarlas es inocuo). X-Frame-Options va por ruta y como
//  SAMEORIGIN: el frontend usa DENY para sí mismo y WordPress no debe heredar ese
//  valor más estricto (rompería los iframes propios de wp-admin, p. ej. la vista
//  previa del Customizer).
// ============================================================================

const nextConfig = readFileSync(
  fileURLToPath(new URL("../../next.config.mjs", import.meta.url)),
  "utf8",
);

/** Parte del sitio anterior al primer `handle`: las directivas globales a toda respuesta. */
const siteLevel = code.slice(0, code.indexOf("handle "));

/** Valor que `next.config.mjs` da a una cabecera. */
function nextHeaderValue(key: string): string {
  const match = nextConfig.match(
    new RegExp(`key:\\s*"${key}",\\s*value:\\s*"([^"]+)"`),
  );
  expect(match, `${key} en next.config.mjs`).not.toBeNull();
  return match![1]!;
}

describe("Caddyfile: cabeceras de seguridad base", () => {
  it.each(["Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy"])(
    "%s va a nivel de sitio y con el mismo valor que next.config.mjs",
    (name) => {
      const value = nextHeaderValue(name);

      expect(siteLevel).toContain(`header >${name} "${value}"`);
    },
  );

  it("las cabeceras con `>` se aplican después del proxy, así que pisan las del upstream", () => {
    for (const name of [
      "Strict-Transport-Security",
      "X-Content-Type-Options",
      "Referrer-Policy",
    ]) {
      expect(siteLevel).toMatch(new RegExp(`header\\s+>${name}\\s`));
    }
  });

  it("X-Frame-Options NO es global: el frontend usa DENY y no debe pisarse", () => {
    expect(siteLevel).not.toContain("X-Frame-Options");
  });
});

describe("Caddyfile: X-Frame-Options SAMEORIGIN en lo que sirve WordPress", () => {
  // `/wp-content/*` lo sirve Caddy desde disco (anidado: `handle` dentro de
  // `handle`), así que su bloque se lee entero y no hasta la primera llave.
  it("/wp-content/* manda X-Frame-Options SAMEORIGIN en lo que sirve y proxya los .php", () => {
    const start = code.indexOf("handle /wp-content/* {");
    expect(start).toBeGreaterThan(-1);
    const block = code.slice(start, code.indexOf("\n    }\n", start));

    expect(block).toContain('header >X-Frame-Options "SAMEORIGIN"');
    expect(block).toContain("reverse_proxy wordpress:80");
    expect(block).toContain("file_server");
  });

  it.each(["/wp-admin/*", "/wp-login.php", "/wp-json/*"])(
    "%s manda X-Frame-Options SAMEORIGIN y sigue proxyando",
    (matcher) => {
      const block = handleBlock(matcher);

      expect(block, `falta el bloque handle ${matcher}`).toBeDefined();
      expect(block).toContain('header >X-Frame-Options "SAMEORIGIN"');
      expect(block).toContain("reverse_proxy wordpress:80");
    },
  );

  it("el frontend (catch-all) no define X-Frame-Options: lo manda Next con DENY", () => {
    const frontend = code.slice(
      code.indexOf("reverse_proxy frontend:3000") - 40,
      code.indexOf("reverse_proxy frontend:3000") + 40,
    );

    expect(frontend).not.toContain("X-Frame-Options");
    expect(nextHeaderValue("X-Frame-Options")).toBe("DENY");
  });
});

// ============================================================================
//  Endurecimiento de la cara pública: menos fingerprinting, límites de cuerpo y
//  timeouts, un error propio, y `uploads/` que nunca ejecuta PHP.
// ============================================================================

describe("Caddyfile: endurecimiento de la cara pública", () => {
  const global = code.slice(0, code.indexOf("{$PUBLIC_DOMAIN"));

  it("deja de anunciar el stack (Server y X-Powered-By del upstream)", () => {
    // `header -Campo` borra y Caddy lo difiere solo (se aplica tras el proxy).
    expect(siteLevel).toContain("header -Server");
    expect(siteLevel).toContain("header -X-Powered-By");
  });

  it("acota el cuerpo de la petición (los medios necesitan 128 MB)", () => {
    expect(code).toContain("request_body {");
    expect(code).toMatch(/max_size 130MB/);
  });

  it("pone timeouts de servidor contra conexiones a goteo", () => {
    expect(global).toContain("servers {");
    expect(global).toMatch(/read_header \d+s/);
    expect(global).toMatch(/idle \d+s/);
  });

  it("responde con un error propio y sin caché, no con la página de Caddy", () => {
    expect(code).toContain("handle_errors {");
    expect(code).toMatch(/handle_errors \{[\s\S]*?Cache-Control "no-store"/);
  });
});

// ============================================================================
//  Tope de cuerpo del BFF separado del de medios.
//
//  El `request_body` global (130 MB) existe para las subidas de la medioteca,
//  pero el catch-all lo heredaba tal cual para `/api/*`: un POST anónimo a un
//  webhook podía llegar con 130 MB y el handler los buffereaba antes de mirar
//  la firma. `/api/*` necesita su propio `handle` ANTES del catch-all, con un
//  tope pequeño; `handle` en Caddy se queda con el PRIMER bloque que casa.
// ============================================================================

describe("Caddyfile: tope de cuerpo estricto para /api/*", () => {
  it("tiene un handle /api/* con request_body max_size 1MB y proxy al frontend", () => {
    const start = code.indexOf("handle /api/* {");

    expect(start, "falta el bloque handle /api/*").toBeGreaterThan(-1);
    const block = code.slice(start, code.indexOf("\n    }\n", start));

    expect(block).toMatch(/request_body \{[\s\S]*?max_size 1MB/);
    expect(block).toContain("reverse_proxy frontend:3000");
  });

  it("/api/* va ANTES del catch-all del frontend (en Caddy gana el primero)", () => {
    const api = code.indexOf("handle /api/* {");
    const catchAll = code.indexOf("handle {\n        reverse_proxy frontend:3000");

    expect(api).toBeGreaterThanOrEqual(0);
    expect(catchAll).toBeGreaterThanOrEqual(0);
    expect(api).toBeLessThan(catchAll);
  });

  it("el tope global de medios sigue siendo 130MB (uploads de 128MB)", () => {
    expect(code).toMatch(/max_size 130MB/);
  });
});

// ============================================================================
//  Ficheros raíz de WordPress que el núcleo no usa.
//
//  `wp-signup.php` y `wp-activate.php` solo existen en multisite y, en sitio
//  único, redirigen a `wp_registration_url()`: con `hwe-login-slug` esa URL ya
//  lleva el slug, así que el `Location` descubría el login oculto. La copia del
//  host del panel (`caddy/admin.caddy.example`) sí manda todo a WordPress, de ahí
//  que el bloque viva en los dos. Los demás no los usa ni el panel ni el BFF.
// ============================================================================

const unusedRootFiles = [
  "/xmlrpc.php",
  "/wp-signup.php",
  "/wp-activate.php",
  "/wp-links-opml.php",
  "/wp-trackback.php",
  "/wp-mail.php",
  "/wp-comments-post.php",
];

const adminCaddy = readFileSync(
  fileURLToPath(new URL("../../../caddy/admin.caddy.example", import.meta.url)),
  "utf8",
);

/** Código sin comentarios: los comentarios nombran estas rutas y no cuentan. */
function withoutComments(source: string): string {
  return source
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

describe.each([
  ["Caddyfile", caddyfile, "handle /wp-content/* {"],
  ["caddy/admin.caddy.example", adminCaddy, "handle @static {"],
] as const)("%s: ficheros raíz que el núcleo no usa", (_name, source, before) => {
  const body = withoutComments(source);
  const start = body.indexOf("handle @unused_root_files {");
  const block =
    start === -1 ? undefined : body.slice(start, body.indexOf("}", start) + 1);

  it("responde 404 y no proxya ninguno de los siete", () => {
    expect(block, "falta el bloque handle @unused_root_files").toBeDefined();
    expect(block).toContain('respond "Not Found" 404');
    expect(block).not.toContain("reverse_proxy");

    const matcher = body.slice(body.indexOf("@unused_root_files {"), start);
    for (const file of unusedRootFiles) {
      expect(matcher).toContain(file);
      // Apache ejecuta el fichero por PATH_INFO (`/wp-signup.php/x`): la regla
      // tiene que cubrir también lo que cuelga de la ruta.
      expect(matcher).toContain(`${file}/*`);
    }
    expect(matcher).not.toContain("/wp-cron.php");
  });

  it("va antes de los estáticos y del catch-all (en Caddy gana el primero)", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start).toBeLessThan(body.indexOf(before));
  });
});

describe("caddy/admin.caddy.example: login oculto por PATH_INFO", () => {
  const body = withoutComments(adminCaddy);
  const block = body.slice(
    body.indexOf("@hidden_login {"),
    body.indexOf("}", body.indexOf("handle @hidden_login {")),
  );

  it("solo con HWE_LOGIN_SLUG corta /wp-login.php y su variante /x", () => {
    expect(body).toContain("@hidden_login {");
    expect(block).toContain('"{$HWE_LOGIN_SLUG:}" != ""');
    expect(block).toContain("/wp-login.php");
    expect(block).toContain("/wp-login.php/*");
    expect(block).toContain('respond "Not Found" 404');
    expect(block).not.toContain("reverse_proxy");
  });

  it("va antes del catch-all del host del panel", () => {
    const start = body.indexOf("@hidden_login {");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start).toBeLessThan(body.lastIndexOf("handle {"));
  });
});

// La compresión es de Caddy: con la de Next activa, Next gzipea antes de llegar al proxy y
// Caddy no recomprime una respuesta ya codificada (ningún navegador recibía zstd).
describe("Caddyfile: compresión", () => {
  it("codifica con zstd (level better) y gzip, y Next no comprime por su cuenta", () => {
    expect(code).toMatch(
      /encode \{[\s\S]*?zstd \{\s*level better\s*\}[\s\S]*?gzip 7[\s\S]*?\}/,
    );
    const nextConfig = readFileSync(
      fileURLToPath(new URL("../../next.config.mjs", import.meta.url)),
      "utf8",
    );
    expect(nextConfig).toMatch(/^\s*compress: false,/m);
  });
});

// `http://www.<dominio>` debe ir al apex en UN salto: con solo `www.<dominio>` Caddy
// redirige antes a https://www y de ahí al apex (dos saltos).
describe("Caddyfile: www → apex", () => {
  it("el bloque de www responde en HTTP y HTTPS y redirige directo al apex", () => {
    const block = code.slice(code.indexOf("http://www."));
    expect(block).toMatch(
      /^http:\/\/www\.\{\$PUBLIC_DOMAIN:localhost\}, https:\/\/www\.\{\$PUBLIC_DOMAIN:localhost\} \{/,
    );
    expect(block).toContain("redir https://{$PUBLIC_DOMAIN:localhost}{uri} permanent");
  });
});

// ============================================================================
//  `/wp-content/*`: solo estáticos de navegador (lista blanca).
//
//  `file_server` servía CUALQUIER fichero que no fuera `.php`: README de plugins,
//  fixtures JSON, `composer.json`, `phpunit.xml.dist`, `debug.log`… Y el orden
//  escrito entre `handle` no era el real: Caddy los reordena por longitud de ruta,
//  así que `/wp-content/*` se compilaba ANTES que el 404 de los `.php` de uploads y
//  los dos bloques de uploads quedaban muertos (el `.php` llegaba a Apache). Por eso
//  todo vive dentro de un `route`, que conserva el orden escrito.
// ============================================================================

/** Bloque que abre `header` (incluida su llave), con llaves anidadas; "" si no existe. */
function block(source: string, header: string): string {
  const start = source.indexOf(header);
  if (start === -1) return "";
  let depth = 0;
  for (let i = start + header.length - 1; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return "";
}

/** Patrón de un matcher `path_regexp <name> <patrón>`, como RegExp de JS. */
function pathRegexp(source: string, name: string): RegExp {
  const match = source.match(new RegExp(`path_regexp ${name} (\\S+)`));
  expect(match, `path_regexp ${name}`).not.toBeNull();
  const pattern = match![1]!;
  // RE2 admite `(?i)` en línea; JS lo pide como bandera.
  return pattern.startsWith("(?i)")
    ? new RegExp(pattern.slice(4), "i")
    : new RegExp(pattern);
}

/** Argumentos de la línea `path …` del matcher con nombre `@name`. */
function matcherPaths(source: string, name: string): string[] {
  const line = block(source, `@${name} {`).match(/^\s*path (.+)$/m);
  expect(line, `línea path de @${name}`).not.toBeNull();
  return line![1]!.trim().split(/\s+/);
}

const assetExtensions = [
  "css",
  "js",
  "mjs",
  "map",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "svg",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "mp4",
  "webm",
  "mp3",
  "ogg",
];

/** El único fichero ajeno a la lista que WooCommerce enlaza desde wp-admin. */
const taxSampleCsv = "/wp-content/plugins/woocommerce/sample-data/sample_tax_rates.csv";

const allowed = [...assetExtensions.map((ext) => `*.${ext}`), taxSampleCsv];

describe.each([
  [
    "Caddyfile",
    caddyfile,
    ["uploads_php", "uploads_private", "php", "uploads", "wp_asset"],
  ],
  [
    "caddy/admin.caddy.example",
    adminCaddy,
    ["uploads_php", "uploads_private", "wp_asset", "wp_apache"],
  ],
] as const)("%s: /wp-content/* solo sirve estáticos", (_name, source, order) => {
  const body = withoutComments(source);
  const wpContent = block(body, "handle /wp-content/* {");
  const route = block(wpContent, "route {");

  it("todo va dentro de un `route`: Caddy no puede reordenar las reglas", () => {
    expect(wpContent, "falta handle /wp-content/*").not.toBe("");
    expect(route, "falta el route que fija el orden").not.toBe("");
    // Un `handle` hermano para uploads se compilaría DESPUÉS de este y quedaría muerto.
    expect(body).not.toContain("handle /wp-content/uploads");
  });

  it("evalúa las reglas en este orden y termina en 404", () => {
    const positions = order.map((name) => route.indexOf(`handle @${name} {`));
    const fallback = route.indexOf("handle {");

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(fallback).toBeGreaterThan(positions.at(-1)!);

    const rest = block(route, "handle {");
    expect(rest).toContain('respond "Not Found" 404');
    expect(rest).not.toContain("reverse_proxy");
    expect(rest).not.toContain("file_server");
  });

  it("la lista blanca es exactamente la acordada", () => {
    expect(matcherPaths(route, "wp_asset").sort()).toEqual([...allowed].sort());
    const asset = block(route, "handle @wp_asset {");
    expect(asset).toContain("file_server");
    expect(asset).toContain('header >X-Frame-Options "SAMEORIGIN"');
  });

  it("un dotfile con extensión permitida no es un asset", () => {
    expect(block(route, "@wp_asset {")).toContain("not path_regexp wp_dotfile ");
    const dotfile = pathRegexp(route, "wp_dotfile");

    expect(dotfile.test("/wp-content/plugins/demo/.eslintrc.js")).toBe(true);
    expect(dotfile.test("/wp-content/plugins/demo/.git/x.js")).toBe(true);
    expect(dotfile.test("/wp-content/plugins/demo/app.min.js")).toBe(false);
  });

  it("un .php en uploads responde 404 y no llega a Apache", () => {
    const regexp = pathRegexp(route, "uploads_php");
    const handle = block(route, "handle @uploads_php {");

    expect(handle).toContain('respond "Not Found" 404');
    expect(handle).not.toContain("reverse_proxy");
    expect(regexp.test("/wp-content/uploads/2026/12/x.php")).toBe(true);
    expect(regexp.test("/wp-content/uploads/x.PHP")).toBe(true);
    // Apache también ejecuta el fichero por PATH_INFO.
    expect(regexp.test("/wp-content/uploads/x.php/algo")).toBe(true);
    expect(regexp.test("/wp-content/plugins/demo/endpoint.php")).toBe(false);
  });

  it("en uploads, lo que WooCommerce protege con .htaccess responde 404", () => {
    const regexp = pathRegexp(route, "uploads_private");
    const handle = block(route, "handle @uploads_private {");

    expect(handle).toContain('respond "Not Found" 404');
    expect(handle).not.toContain("reverse_proxy");
    for (const path of [
      "wc-logs/fatal-errors.log",
      "woocommerce_uploads/ebook.pdf",
      "woocommerce_uploads/reports/pedidos.csv",
      "woocommerce_transient_files/2026-12-02/x",
      "wc-imports/clientes.csv",
      "WC-LOGS/x.log",
      "wc-logs",
      ".htaccess",
      "2026/12/.oculto.png",
    ]) {
      expect(regexp.test(`/wp-content/uploads/${path}`), path).toBe(true);
    }
    // La medioteca y los feeds de producto (públicos a propósito) siguen abiertos.
    for (const path of [
      "2026/12/foto.png",
      "2026/12/ficha.pdf",
      "product-feeds/feed.json",
      "wc-logs-publico/a.png",
      "2026/wc-logs/a.png",
    ]) {
      expect(regexp.test(`/wp-content/uploads/${path}`), path).toBe(false);
    }
  });
});

describe("Caddyfile: reparto de /wp-content/*", () => {
  const route = block(
    block(withoutComments(caddyfile), "handle /wp-content/* {"),
    "route {",
  );

  it("uploads se sirve entero desde disco, con un año de caché", () => {
    expect(route).toContain("@uploads path /wp-content/uploads/*\n");
    const uploads = block(route, "handle @uploads {");

    expect(uploads).toContain("file_server");
    expect(uploads).toContain("max-age=31536000");
    expect(uploads).toContain('header >X-Frame-Options "SAMEORIGIN"');
  });

  it("el año de caché es solo para uploads; el resto de wp-content revalida", () => {
    const asset = block(route, "handle @wp_asset {");

    expect(asset).toContain("max-age=3600, must-revalidate");
    expect(asset).not.toContain("max-age=31536000");
  });

  it("los .php fuera de uploads siguen yendo a Apache; nada de uploads llega", () => {
    const matcher = block(route, "@php {");

    expect(matcher).toMatch(/^\s*path \*\.php$/m);
    expect(matcher).toMatch(/^\s*not path \/wp-content\/uploads\/\*$/m);
    expect(block(route, "handle @php {")).toContain("reverse_proxy wordpress:80");
  });
});

describe("caddy/admin.caddy.example: reparto de /wp-content/*", () => {
  const body = withoutComments(adminCaddy);
  const route = block(block(body, "handle /wp-content/* {"), "route {");

  it("los .php y el resto de uploads siguen yendo a Apache, con sus cabeceras", () => {
    // `*.php/*` es el PATH_INFO (`plugins/demo/x.php/foo`). Con `*` en los dos extremos
    // Caddy busca la subcadena; en `/wp-content/*.php/*` el `*` central no cruza `/` y
    // solo casaría un `.php` colgado directamente de `wp-content`.
    expect(route).toContain("@wp_apache path *.php *.php/* /wp-content/uploads/*\n");
    const apache = block(route, "handle @wp_apache {");

    expect(apache).toContain("reverse_proxy wordpress:80");
    for (const header of [
      "X-Frame-Options",
      "Strict-Transport-Security",
      "X-Content-Type-Options",
      "Referrer-Policy",
    ]) {
      expect(apache).toContain(`header >${header} `);
    }
  });

  it("uploads/hwe-restricted/ responde 404 antes de servir estáticos o ir a Apache", () => {
    // Los medios restringidos de las tiendas (docs/HOSTS.md) solo los sirve el host de su
    // tienda: el panel los servía como estático público (`@wp_asset`, caché de un año).
    const restricted = route.indexOf("@uploads_restricted path_regexp");
    expect(restricted).toBeGreaterThan(-1);
    expect(restricted).toBeLessThan(route.indexOf("@wp_asset {"));
    expect(restricted).toBeLessThan(route.indexOf("@wp_apache path"));
    expect(route).toContain(
      "@uploads_restricted path_regexp uploads_restricted (?i)^/wp-content/uploads/hwe-restricted(/|$)",
    );
    expect(route).toMatch(/handle @uploads_restricted \{\s*respond "Not Found" 404/);
  });

  it("va antes de @static, que sirve por extensión cualquier ruta", () => {
    const wpContent = body.indexOf("handle /wp-content/* {");

    expect(wpContent).toBeGreaterThanOrEqual(0);
    expect(wpContent).toBeLessThan(body.indexOf("handle @static {"));
  });
});

// ============================================================================
//  Sitios de tienda por host (`caddy/store*.caddy.example`, docs/HOSTS.md): solo el
//  frontend; WordPress en 404; el cerrado, además, sin indexar, sin Referer, sin la
//  marca del principal y con sus medios restringidos servidos solo allí.
// ============================================================================

function exampleCode(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../../caddy/${name}`, import.meta.url)),
    "utf8",
  )
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

describe.each(["store.caddy.example", "store-closed.caddy.example"])(
  "caddy/%s: solo el frontend",
  (name) => {
    const site = exampleCode(name);

    it("WordPress responde 404 (panel, login, REST, GraphQL y ficheros raíz)", () => {
      const matcher = site.slice(
        site.indexOf("@wordpress {"),
        site.indexOf("}", site.indexOf("@wordpress {")),
      );
      for (const path of [
        "/wp-admin/*",
        "/wp-login.php",
        "/wp-json/*",
        "/graphql",
        "/xmlrpc.php",
      ]) {
        expect(matcher, path).toContain(path);
      }
      expect(site.indexOf("handle @wordpress")).toBeLessThan(site.indexOf("handle {"));
      expect(site).toMatch(/handle @wordpress \{\s*respond "Not Found" 404/);
    });

    it("solo proxya al frontend, nunca a WordPress", () => {
      expect(site).toContain("reverse_proxy frontend:3000");
      expect(site).not.toContain("reverse_proxy wordpress");
    });
  },
);

describe("caddy/store-closed.caddy.example: host cerrado", () => {
  const site = exampleCode("store-closed.caddy.example");

  it("pisa Referrer-Policy y X-Robots-Tag en toda respuesta (también errores)", () => {
    expect(site).toContain('header >Referrer-Policy "no-referrer"');
    expect(site).toContain('header >X-Robots-Tag "noindex, nofollow"');
    const errors = site.slice(site.indexOf("handle_errors {"));
    expect(errors).toContain('header >X-Robots-Tag "noindex, nofollow"');
  });

  it("no publica iconos, manifiesto, security.txt ni las tarjetas del principal", () => {
    const brand = site.slice(
      site.indexOf("@brand {"),
      site.indexOf("}", site.indexOf("@brand {")),
    );
    for (const path of [
      "/favicon.ico",
      "/icon",
      "/apple-icon",
      "/manifest.webmanifest",
      "/.well-known/security.txt",
      "/api/og",
      "/api/icon",
    ]) {
      expect(brand, path).toContain(path);
    }
    expect(site.indexOf("handle @brand")).toBeLessThan(site.indexOf("handle /api/*"));
  });

  it("sirve sus medios restringidos con noindex y cierra el resto de /wp-content", () => {
    const block = site.slice(site.indexOf("handle /wp-content/* {"));
    const restricted = block.indexOf(
      "@restricted path /wp-content/uploads/hwe-restricted/",
    );
    const php = block.indexOf("@restricted_php");
    const fallback = block.indexOf('respond "Not Found" 404', restricted);
    expect(php).toBeGreaterThan(-1);
    expect(php).toBeLessThan(restricted);
    expect(restricted).toBeLessThan(fallback);
    expect(block).toContain('header >X-Robots-Tag "noindex, nofollow, noimageindex"');
  });
});

describe("Caddyfile: medios restringidos de las tiendas", () => {
  it("uploads/hwe-restricted/ responde 404 en el dominio público, antes de servir uploads", () => {
    const block = code.slice(code.indexOf("handle /wp-content/* {"));
    const restricted = block.indexOf("@uploads_restricted path_regexp");
    const uploads = block.indexOf("@uploads path /wp-content/uploads/*");
    expect(restricted).toBeGreaterThan(-1);
    expect(restricted).toBeLessThan(uploads);
    expect(block).toMatch(/handle @uploads_restricted \{\s*respond "Not Found" 404/);
  });
});

// ============================================================================
//  Borrado de cabeceras del upstream: `header -Campo`, nunca `header >-Campo`.
//
//  En Caddy 2.11 `>-Server` NO borra: el parser toma `-Server` como el nombre de
//  una cabecera nueva y vacía (`set: {"-Server": [""]}`), así que salían
//  `-Server:` y `-X-Powered-By:` vacías y `Server: Apache` seguía saliendo
//  (comprobado con caddy:2.11-alpine). `header -Server` sí borra y Caddy activa
//  el diferido solo cuando hay un borrado.
// ============================================================================

describe.each([
  ["Caddyfile", caddyfile],
  ["caddy/admin.caddy.example", adminCaddy],
  ["caddy/store.caddy.example", exampleCode("store.caddy.example")],
  ["caddy/store-closed.caddy.example", exampleCode("store-closed.caddy.example")],
] as const)("%s: borra Server y X-Powered-By", (_name, source) => {
  const body = withoutComments(source);

  it("usa `header -Campo` (el borrado real)", () => {
    expect(body).toMatch(/^\s*header -Server$/m);
    expect(body).toMatch(/^\s*header -X-Powered-By$/m);
  });

  it("no usa `header >-Campo` (en Caddy 2.11 crea una cabecera vacía)", () => {
    expect(body).not.toMatch(/header\s+>-/);
  });
});

// ============================================================================
//  Punto de extensión de la instancia DENTRO del sitio público y del panel.
//
//  `caddy/conf.d/*.caddy` se importa a nivel superior: sirve para sitios NUEVOS, no
//  para tocar el público (un segundo bloque con el mismo host choca). Sin un import
//  dentro del sitio, una instancia tenía que copiar el Caddyfile entero para poner
//  basic auth en pruebas o retirar una ruta.
// ============================================================================

describe("Caddyfile y caddy/admin.caddy.example: import de la instancia dentro del sitio", () => {
  it("el sitio público importa caddy/site.d (montada en /etc/caddy/site.d)", () => {
    const site = code.slice(code.indexOf("{$PUBLIC_DOMAIN:localhost} {"));
    expect(site.slice(0, site.indexOf("\n}\n"))).toContain(
      "import /etc/caddy/site.d/*.caddy",
    );
  });

  it("el host del panel importa caddy/admin.d", () => {
    expect(withoutComments(adminCaddy)).toContain("import /etc/caddy/admin.d/*.caddy");
  });

  it("el compose de producción monta las dos carpetas en solo lectura", () => {
    const prod = readFileSync(
      fileURLToPath(new URL("../../../docker-compose.prod.yml", import.meta.url)),
      "utf8",
    );
    expect(prod).toContain("- ./caddy/site.d:/etc/caddy/site.d:ro");
    expect(prod).toContain("- ./caddy/admin.d:/etc/caddy/admin.d:ro");
  });

  it("el ejemplo de basic auth deja fuera /api/* (webhooks de pasarela y health)", () => {
    const example = readFileSync(
      fileURLToPath(
        new URL("../../../caddy/site.d/basic-auth.caddy.example", import.meta.url),
      ),
      "utf8",
    );
    expect(withoutComments(example)).toMatch(/not path \/api\/\*/);
    expect(withoutComments(example)).toContain("basic_auth @hwe_basic_auth");
  });

  it("el compose pasa a Caddy cada variable que leen los ejemplos de site.d y admin.d", () => {
    const prod = readFileSync(
      fileURLToPath(new URL("../../../docker-compose.prod.yml", import.meta.url)),
      "utf8",
    );
    const caddyService = prod.slice(prod.indexOf("\n  caddy:"));
    const environment = caddyService.slice(
      caddyService.indexOf("environment:"),
      caddyService.indexOf("depends_on:"),
    );
    const dir = new URL("../../../caddy/", import.meta.url);
    const examples = ["site.d", "admin.d"].flatMap((sub) =>
      readdirSync(new URL(`${sub}/`, dir))
        .filter((name) => name.endsWith(".example"))
        .map((name) => readFileSync(new URL(`${sub}/${name}`, dir), "utf8")),
    );
    const vars = new Set(
      examples.flatMap((text) =>
        [...withoutComments(text).matchAll(/\{\$([A-Z0-9_]+)/g)].map((m) => m[1]),
      ),
    );
    expect(vars.size).toBeGreaterThan(0);
    for (const name of vars) expect(environment).toContain(`${name}:`);
  });
});

// ============================================================================
//  `/wp-includes/*` con el panel en el dominio público (sin ADMIN_DOMAIN).
//
//  No tenía `handle` y caía en Next (404): los scripts del editor de bloques que
//  WordPress no concatena no cargaban. Con ADMIN_DOMAIN, el panel los pide a su host y
//  aquí siguen cayendo en Next.
// ============================================================================

describe("Caddyfile: /wp-includes/* sin ADMIN_DOMAIN", () => {
  const start = code.indexOf("@wp_includes {");
  const matcher = code.slice(start, code.indexOf("\n    }", start));
  const block = code.slice(
    code.indexOf("handle @wp_includes {"),
    code.indexOf("\n    }\n", code.indexOf("handle @wp_includes {")),
  );

  it("solo aplica sin ADMIN_DOMAIN", () => {
    expect(start).toBeGreaterThan(-1);
    expect(matcher).toContain('expression `"{$ADMIN_DOMAIN:}" == ""`');
    expect(matcher).toContain("path /wp-includes/*");
  });

  it("sirve assets desde el volumen del core y nunca ejecuta otro .php", () => {
    expect(block).toContain("root * /var/www/html");
    expect(block).toContain("file_server");
    expect(block).toMatch(/@wp_includes_asset \{\s*path \*\.css \*\.js/);
    expect(block).not.toMatch(/path [^\n]*\*\.php/);
    expect(block).toMatch(/handle \{\s*respond "Not Found" 404/);
  });

  it("el TinyMCE concatenado del editor clásico es el único .php que llega a WordPress", () => {
    expect(block).toContain(
      "@wp_includes_tinymce path /wp-includes/js/tinymce/wp-tinymce.php",
    );
    expect(block.match(/reverse_proxy wordpress:80/g)).toHaveLength(1);
  });
});
