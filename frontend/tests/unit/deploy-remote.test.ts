import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

// ============================================================================
//  v2.19.1: lo que el CD hace en el servidor y la comprobación de después.
//
//  deploy-remote.sh se prueba contra un repositorio git de verdad (checkout, árbol
//  sucio, vuelta atrás) y un `docker` falso que apunta cada llamada con el
//  `COMPOSE_FILE` que recibió. smoke-check.sh, contra un servidor HTTP local con una
//  basic auth como la de un entorno de pruebas.
// ============================================================================

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DEPLOY = path.join(ROOT, ".github/scripts/deploy-remote.sh");
const SMOKE = path.join(ROOT, ".github/scripts/smoke-check.sh");
const LOAD_ENV = path.join(ROOT, "backend/scripts/lib/load-env.sh");

/** Entorno limpio: nada de COMPOSE_FILE/ADMIN_DOMAIN heredados de quien lanza el test. */
function baseEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "test",
    LANG: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    ...extra,
  };
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: baseEnv({}) });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

describe("deploy-remote.sh", () => {
  let dir: string;
  let bin: string;
  let log: string;
  let target: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "hwe-deploy-"));
    bin = path.join(dir, ".bin-fake");
    log = path.join(dir, ".docker.log");
    mkdirSync(bin);
    // `docker` falso: apunta COMPOSE_FILE y los argumentos; falla si casan FAKE_DOCKER_FAIL.
    writeFileSync(
      path.join(bin, "docker"),
      [
        "#!/bin/sh",
        'printf "COMPOSE_FILE=%s ARGS=%s\\n" "${COMPOSE_FILE-}" "$*" >> "$FAKE_DOCKER_LOG"',
        'if [ -n "${FAKE_DOCKER_FAIL-}" ] && printf "%s" "$*" | grep -q -- "$FAKE_DOCKER_FAIL"; then',
        '  echo "fallo simulado" >&2; exit 1',
        "fi",
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "docker"), 0o755);

    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "ci@example.com");
    git(dir, "config", "user.name", "CI");
    git(dir, "config", "commit.gpgsign", "false");
    mkdirSync(path.join(dir, ".github/scripts"), { recursive: true });
    mkdirSync(path.join(dir, "backend/scripts/lib"), { recursive: true });
    mkdirSync(path.join(dir, "caddy/conf.d"), { recursive: true });
    copyFileSync(DEPLOY, path.join(dir, ".github/scripts/deploy-remote.sh"));
    copyFileSync(LOAD_ENV, path.join(dir, "backend/scripts/lib/load-env.sh"));
    writeFileSync(path.join(dir, "docker-compose.prod.yml"), "services: {}\n");
    writeFileSync(
      path.join(dir, ".gitignore"),
      ".bin-fake/\n.docker.log\n.env.prod\nbackups/\n",
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "A");
    // La versión a desplegar trae la capa de la instancia; el servidor sigue en `main`.
    git(dir, "checkout", "-q", "-b", "release");
    writeFileSync(path.join(dir, "docker-compose.capa.yml"), "services: {}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "B");
    target = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(mode: string, extra: Record<string, string> = {}) {
    const result = spawnSync("sh", [".github/scripts/deploy-remote.sh", mode], {
      cwd: dir,
      encoding: "utf8",
      env: baseEnv({
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_DOCKER_LOG: log,
        DEPLOY_SHA: target,
        DEPLOY_REF: "v9.9.9",
        ...extra,
      }),
    });
    let calls: string[] = [];
    try {
      calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      calls = [];
    }
    return { ...result, calls };
  }

  function envProd(content: string) {
    writeFileSync(path.join(dir, ".env.prod"), content);
  }

  const head = () => git(dir, "rev-parse", "HEAD");
  const branch = () =>
    spawnSync("git", ["symbolic-ref", "-q", "--short", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).stdout.trim();

  it("despliega el commit con las capas de COMPOSE_FILE de .env.prod y sin -f", () => {
    envProd(
      "COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml\nPUBLIC_DOMAIN=x\n",
    );

    const result = run("deploy");

    expect(result.status, result.stderr).toBe(0);
    expect(head()).toBe(target);
    expect(branch()).toBe("");
    expect(result.calls.length).toBeGreaterThan(0);
    for (const call of result.calls.filter((c) => c.includes("ARGS=compose"))) {
      expect(call).toContain(
        "COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml ",
      );
      expect(call).not.toMatch(/\s-f\s/);
      expect(call).toContain("--env-file .env.prod");
    }
    const order = [
      "config --quiet",
      "run --rm --no-deps -T --entrypoint caddy caddy validate",
      "pull frontend",
      "up -d --remove-orphans",
      "exec -T caddy caddy reload",
      "image prune -f",
    ].map((needle) => result.calls.findIndex((c) => c.includes(needle)));
    expect(
      order.every((i) => i >= 0),
      result.calls.join("\n"),
    ).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("sin COMPOSE_FILE en .env.prod usa docker-compose.prod.yml, como antes", () => {
    envProd("PUBLIC_DOMAIN=x\n");

    const result = run("deploy");

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.find((c) => c.includes("up -d"))).toContain(
      "COMPOSE_FILE=docker-compose.prod.yml ARGS=",
    );
  });

  it.each([
    [
      'COMPOSE_FILE="docker-compose.prod.yml:docker-compose.capa.yml"',
      "entre comillas",
    ],
    [
      "COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml # capas",
      "con comentario",
    ],
    [
      "export COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml\r",
      "export y CRLF",
    ],
  ])("lee %j (%s) como Compose", (line) => {
    envProd(`${line}\n`);

    const result = run("deploy");

    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.find((c) => c.includes("up -d"))).toContain(
      "COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml ",
    );
  });

  it("con cambios locales en ficheros versionados no toca nada", () => {
    envProd("PUBLIC_DOMAIN=x\n");
    writeFileSync(
      path.join(dir, "docker-compose.prod.yml"),
      "services: {} # editado a mano\n",
    );

    const result = run("deploy");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("cambios locales");
    expect(result.stderr).toContain("docker-compose.prod.yml");
    expect(result.calls).toEqual([]);
    expect(branch()).toBe("main");
  });

  it("si caddy validate falla, vuelve el checkout atrás y no levanta nada", () => {
    envProd("COMPOSE_FILE=docker-compose.prod.yml:docker-compose.capa.yml\n");

    const result = run("deploy", { FAKE_DOCKER_FAIL: "validate" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("caddy validate");
    expect(branch()).toBe("main");
    expect(result.calls.some((c) => c.includes("up -d"))).toBe(false);
    expect(result.calls.some((c) => c.includes("pull"))).toBe(false);
  });

  it("si COMPOSE_FILE lista un fichero que no existe, vuelve atrás sin llamar a Compose", () => {
    envProd("COMPOSE_FILE=docker-compose.prod.yml:docker-compose.otra.yml\n");

    const result = run("deploy");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("docker-compose.otra.yml");
    expect(branch()).toBe("main");
    expect(result.calls).toEqual([]);
  });

  it("un sitio de conf.d con {$ADMIN_DOMAIN} y la variable vacía falla antes de Caddy", () => {
    envProd("ADMIN_DOMAIN=\n");
    writeFileSync(path.join(dir, "caddy/conf.d/admin.caddy"), "{$ADMIN_DOMAIN} {\n}\n");

    const result = run("deploy");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ADMIN_DOMAIN");
    expect(result.stderr).toContain("caddy/conf.d/admin.caddy");
    expect(branch()).toBe("main");
    expect(result.calls.some((c) => c.includes("validate"))).toBe(false);
    expect(result.calls.some((c) => c.includes("up -d"))).toBe(false);
  });

  it("con ADMIN_DOMAIN definida, el mismo sitio despliega", () => {
    envProd("ADMIN_DOMAIN=admin.example.com\n");
    writeFileSync(path.join(dir, "caddy/conf.d/admin.caddy"), "{$ADMIN_DOMAIN} {\n}\n");

    const result = run("deploy");

    expect(result.status, result.stderr).toBe(0);
  });

  it.each([
    ["$(id)", "sustitución de comando"],
    ["abc123", "SHA corto"],
    ["", "vacío"],
  ])("rechaza DEPLOY_SHA=%j (%s) sin tocar nada", (sha) => {
    envProd("PUBLIC_DOMAIN=x\n");

    const result = run("deploy", { DEPLOY_SHA: sha });

    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([]);
    expect(branch()).toBe("main");
  });

  it("backup: copia con la pila actual, sin mover el checkout, y exige un volcado reciente", () => {
    envProd("COMPOSE_FILE=docker-compose.prod.yml\n");

    const withoutDump = run("backup");
    expect(withoutDump.status).not.toBe(0);
    expect(withoutDump.stderr).toContain("15 minutos");
    expect(withoutDump.calls[0]).toContain(
      "COMPOSE_FILE=docker-compose.prod.yml ARGS=compose --env-file .env.prod exec -T backup",
    );

    mkdirSync(path.join(dir, "backups"));
    writeFileSync(path.join(dir, "backups/db-20261220-120000.sql.gz"), "dump");
    const withDump = run("backup");
    expect(withDump.status, withDump.stderr).toBe(0);
    expect(branch()).toBe("main");
  });
});

// ----------------------------------------------------------------------------

describe("smoke-check.sh", () => {
  const USER = "equipo";
  const PASS = "clave-de-prueba";
  const authHeader = `Basic ${Buffer.from(`${USER}:${PASS}`).toString("base64")}`;
  let server: Server;
  let base: string;
  let health = 200;
  let rootStatus = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? "/";
      if (url.startsWith("/api/health")) {
        res.writeHead(health).end();
        return;
      }
      // Basic auth en todo salvo /api/* (como caddy/site.d/basic-auth.caddy.example).
      if (url !== "/robots.txt" && req.headers.authorization !== authHeader) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' }).end();
        return;
      }
      res.writeHead(url === "/" && rootStatus ? rootStatus : 200).end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    health = 200;
    rootStatus = 0;
  });

  // Asíncrono: con spawnSync el servidor de este mismo proceso no podría responder.
  function smoke(extra: Record<string, string> = {}) {
    return new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        const child = spawn("sh", [SMOKE, base], {
          env: baseEnv({ SMOKE_HEALTH_RETRIES: "0", ...extra }),
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      },
    );
  }

  it("sin credenciales: health obligatorio, las rutas con 401 se saltan con aviso", async () => {
    const result = await smoke();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("200 /api/health?ready=1");
    expect(result.stdout).toContain("200 /robots.txt");
    expect(result.stdout).toMatch(/::notice::401 \/: .*SMOKE_BASIC_AUTH/);
    expect(result.stdout).toMatch(/::notice::401 \/sitemap\.xml/);
  });

  it("con SMOKE_BASIC_AUTH comprueba también las rutas protegidas", async () => {
    const result = await smoke({ SMOKE_BASIC_AUTH: `${USER}:${PASS}` });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("200 /\n");
    expect(result.stdout).toContain("200 /sitemap.xml");
    expect(result.stdout).not.toContain("::notice::");
  });

  it("con SMOKE_BASIC_AUTH equivocada, un 401 es un fallo", async () => {
    const result = await smoke({ SMOKE_BASIC_AUTH: `${USER}:otra` });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SMOKE_BASIC_AUTH no vale");
  });

  it("un error de servidor en una ruta es un fallo", async () => {
    rootStatus = 500;

    const result = await smoke({ SMOKE_BASIC_AUTH: `${USER}:${PASS}` });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("::error::500 /");
  });

  it("sin health listo falla, haya o no credenciales", async () => {
    health = 503;

    const result = await smoke();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("/api/health?ready=1");
  });
});
