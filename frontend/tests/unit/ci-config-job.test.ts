import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// ============================================================================
//  v2.19.1: el job `config` de CI valida lo que de verdad arranca el servidor.
//
//  · Compose: además de la base, la combinación de la instancia (`COMPOSE_FILE` de
//    la variable de repositorio `COMPOSE_FILE_PROD` o de `.env.prod.example`).
//  · Caddy: además del Caddyfile solo, el Caddy de Compose con caddy/conf.d, site.d y
//    admin.d montados y las variables de la base y de sus capas.
// ============================================================================

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CI = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");

/** El cuerpo de `run: |` del paso con ese nombre, sin la sangría del YAML. */
function stepRun(name: string): string {
  const start = CI.indexOf(`- name: ${name}\n`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const lines = CI.slice(start).split("\n");
  const runAt = lines.findIndex((l) => /^\s*run: \|\s*$/.test(l));
  const indent = lines[runAt]!.search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  const pad = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(pad)).join("\n");
}

function stepBlock(name: string): string {
  const start = CI.indexOf(`- name: ${name}\n`);
  const next = CI.indexOf("- name: ", start + 1);
  return CI.slice(start, next);
}

describe("CI config: combinación de Compose de la instancia", () => {
  const script = stepRun("Validar docker-compose (prod)");
  let dir: string;
  let log: string;
  let githubEnv: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "hwe-ci-config-"));
    log = path.join(dir, "docker.log");
    githubEnv = path.join(dir, "github.env");
    writeFileSync(githubEnv, "");
    mkdirSync(path.join(dir, "bin"));
    writeFileSync(
      path.join(dir, "bin/docker"),
      '#!/bin/sh\nprintf "COMPOSE_FILE=%s ARGS=%s\\n" "${COMPOSE_FILE-}" "$*" >> "$FAKE_DOCKER_LOG"\n',
    );
    chmodSync(path.join(dir, "bin/docker"), 0o755);
    mkdirSync(path.join(dir, "backend/scripts/lib"), { recursive: true });
    copyFileSync(
      path.join(ROOT, "backend/scripts/lib/load-env.sh"),
      path.join(dir, "backend/scripts/lib/load-env.sh"),
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(extra: Record<string, string> = {}) {
    const result = spawnSync("bash", ["-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
        NODE_ENV: "test",
        FAKE_DOCKER_LOG: log,
        GITHUB_ENV: githubEnv,
        ...extra,
      },
    });
    const calls = (() => {
      try {
        return readFileSync(log, "utf8").trim().split("\n");
      } catch {
        return [];
      }
    })();
    return { ...result, calls, env: readFileSync(githubEnv, "utf8") };
  }

  it("valida siempre la base con -f docker-compose.prod.yml, sola y con la capa de copias", () => {
    const result = run();

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      "COMPOSE_FILE= ARGS=compose -f docker-compose.prod.yml config --quiet",
      "COMPOSE_FILE= ARGS=compose -f docker-compose.prod.yml -f docker-compose.backup-offsite.yml config --quiet",
    ]);
    expect(result.env).toBe("PROD_COMPOSE_FILE=docker-compose.prod.yml\n");
  });

  it("toma la combinación de COMPOSE_FILE en .env.prod.example", () => {
    writeFileSync(
      path.join(dir, ".env.prod.example"),
      "# capas\nCOMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml\nPUBLIC_DOMAIN=x\n",
    );

    const result = run();

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toContain(
      "COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml ARGS=compose config --quiet",
    );
    expect(result.env).toBe(
      "PROD_COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml\n",
    );
  });

  it("la variable de repositorio COMPOSE_FILE_PROD manda sobre el ejemplo", () => {
    writeFileSync(
      path.join(dir, ".env.prod.example"),
      "COMPOSE_FILE=docker-compose.prod.yml\n",
    );

    const result = run({
      COMPOSE_FILE_PROD: "docker-compose.prod.yml:docker-compose.otra.yml",
    });

    expect(result.calls).toContain(
      "COMPOSE_FILE=docker-compose.prod.yml:docker-compose.otra.yml ARGS=compose config --quiet",
    );
  });

  it("el paso recibe COMPOSE_FILE_PROD de las variables del repositorio", () => {
    expect(stepBlock("Validar docker-compose (prod)")).toContain(
      "COMPOSE_FILE_PROD: ${{ vars.COMPOSE_FILE_PROD }}",
    );
  });
});

describe("CI config: Caddy con las extensiones de la instancia", () => {
  const block = stepBlock("Validar Caddy con las extensiones de la instancia");

  it("valida el Caddy de Compose (conf.d, site.d y admin.d montados) con la combinación", () => {
    expect(block).toContain('export COMPOSE_FILE="$PROD_COMPOSE_FILE"');
    expect(block).toMatch(
      /docker compose run --rm --no-deps -T --entrypoint caddy caddy \\\n\s+validate --adapter caddyfile --config \/etc\/caddy\/Caddyfile/,
    );
  });

  it("da valores de prueba a lo que exigen los ejemplos copiados", () => {
    expect(block).toContain("ADMIN_DOMAIN: admin.example.com");
    expect(block).toMatch(/BASIC_AUTH_USER: \S+/);
    expect(block).toMatch(/BASIC_AUTH_HASH: \$2a\$\d+\$\S{53}/);
  });

  it("los montajes son los de Compose: el servicio caddy monta las tres carpetas", () => {
    const compose = readFileSync(path.join(ROOT, "docker-compose.prod.yml"), "utf8");
    for (const dirName of ["conf.d", "site.d", "admin.d"]) {
      expect(compose).toContain(`- ./caddy/${dirName}:/etc/caddy/${dirName}:ro`);
    }
  });

  it("sigue validando el Caddyfile solo, sin ADMIN_DOMAIN", () => {
    expect(stepRun("Validar Caddyfile")).toContain(
      'docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11-alpine',
    );
  });
});
