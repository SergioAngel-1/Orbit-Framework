// ============================================================================
//  Consumidor mínimo del contrato HWE (docs/FRONTEND_CONNECT.md) — Node ≥ 20.
//
//  Demuestra, sin ningún framework, las tres superficies estables:
//   1. Config pública dinámica  → GET  {WP}/wp-json/hwe/v1/config
//   2. Catálogo (lectura)       → POST {WP}/graphql        (WPGraphQL/WooGraphQL)
//   3. BFF                      → GET  {BFF}/api/health  +  GET {BFF}/api/csrf
//
//  El paso 2 es una llamada de SERVIDOR a servidor: WordPress solo atiende a GraphQL si la
//  petición trae la firma interna (`X-HWE-Internal-Signature`: un HMAC con el secreto
//  compartido HWE_REVALIDATION_SECRET como clave; el secreto no viaja, ver
//  docs/UPGRADE.md §3.25) o viene de WP-CLI; un navegador no puede ni debe llamarlo.
//
//  Uso:  WP_URL=http://localhost:8080 BFF_URL=http://localhost:3000 \
//        HWE_REVALIDATION_SECRET=<el de tu .env> node index.mjs
// ============================================================================

import { createHash, createHmac } from "node:crypto";

const WP = (process.env.WP_URL ?? "http://localhost:8080").replace(/\/$/, "");
const BFF = (process.env.BFF_URL ?? "http://localhost:3000").replace(/\/$/, "");
const INTERNAL_SECRET = process.env.HWE_REVALIDATION_SECRET?.trim() ?? "";

// Firma interna de una petición a WordPress: HMAC-SHA256 con el secreto como clave sobre
// método, ruta+consulta, hora, SHA-256 del cuerpo y las cabeceras de confianza (vacías aquí).
function signInternalRequest(method, url, body) {
  const target = new URL(url);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const contentSha = createHash("sha256").update(body).digest("hex");
  const canonical = [
    "HWE-HMAC-SHA256-V1",
    method.toUpperCase(),
    `${target.pathname}${target.search}`,
    timestamp,
    contentSha,
    "x-hwe-access-user:",
    "x-hwe-scope:",
    "x-hwe-scope-isolation:",
  ].join("\n");
  return {
    "X-HWE-Timestamp": timestamp,
    "X-HWE-Content-SHA256": contentSha,
    "X-HWE-Internal-Signature": `v1=${createHmac("sha256", INTERNAL_SECRET).update(canonical).digest("hex")}`,
  };
}

const PRODUCTS_QUERY = /* GraphQL */ `
  query LatestProducts($first: Int!) {
    products(first: $first) {
      nodes {
        id
        name
        ... on SimpleProduct {
          price
        }
        ... on VariableProduct {
          price
        }
      }
    }
  }
`;

async function main() {
  // 1. Config pública (marca, diseño, flags) ---------------------------------
  const configRes = await fetch(`${WP}/wp-json/hwe/v1/config`);
  if (!configRes.ok) throw new Error(`config: HTTP ${configRes.status}`);
  const config = await configRes.json();
  console.log(`✔ Marca: ${config.brand?.name} — ${config.brand?.tagline}`);
  console.log(
    `  Flags: reviews=${config.ecommerce?.reviews_enabled} wishlist=${config.ecommerce?.wishlist_enabled}`,
  );

  // 2. Catálogo por GraphQL ---------------------------------------------------
  if (!INTERNAL_SECRET) {
    throw new Error(
      "falta HWE_REVALIDATION_SECRET: WordPress responde 404 a GraphQL sin la firma interna",
    );
  }
  const gqlUrl = `${WP}/graphql`;
  const gqlBody = JSON.stringify({ query: PRODUCTS_QUERY, variables: { first: 3 } });
  const gqlRes = await fetch(gqlUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...signInternalRequest("POST", gqlUrl, gqlBody),
    },
    body: gqlBody,
  });
  if (!gqlRes.ok) throw new Error(`graphql: HTTP ${gqlRes.status}`);
  const gql = await gqlRes.json();
  if (gql.errors) throw new Error(`graphql: ${gql.errors.map((e) => e.message).join(" | ")}`);
  for (const p of gql.data.products.nodes) {
    console.log(`✔ Producto: ${p.name} (${p.price ?? "sin precio"})`);
  }

  // 3. BFF: salud + token CSRF (primer paso de CUALQUIER escritura) -----------
  const health = await fetch(`${BFF}/api/health`).then((r) => r.json());
  console.log(`✔ BFF health: ${JSON.stringify(health.status ?? health)}`);

  const csrfRes = await fetch(`${BFF}/api/csrf`);
  const csrf = await csrfRes.json();
  console.log(`✔ CSRF token emitido: ${String(csrf.token ?? "").slice(0, 12)}…`);
  console.log("  (Las escrituras requieren reenviar este token en X-CSRF-Token junto a la");
  console.log("   cookie de la respuesta — flujo completo en docs/FRONTEND_CONNECT.md §A.2.)");
}

main().catch((err) => {
  console.error(`✘ ${err.message}`);
  console.error("  ¿Está levantada la pila? (docker compose up -d  +  frontend en :3000)");
  process.exit(1);
});
