import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ============================================================================
//  El contenedor `backup` de producción tiene que hacer copias de verdad.
//
//  Fallo silencioso reproducido con alpine:3.23: con `cap_drop: ALL`, `crond`
//  (busybox) no puede cambiar de usuario ni de grupos para lanzar cada tarea —aunque
//  ya sea root— y la descarta sin ninguna salida. El contenedor salía sano y con el
//  cron programado, y no se hacía ni una copia. Con SETUID y SETGID la tarea corre.
//
//  Y el panel habla con el contenedor por archivos fuera del docroot
//  (`./backups`, ver HWE_BACKUPS_DIR): la config, el disparador de "Backup ahora" y
//  el estado de cada corrida (hwe-backup-status.json, que lee el panel).
// ============================================================================

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../../${relative}`, import.meta.url)), "utf8");

const prod = read("docker-compose.prod.yml");
// Sin comentarios: las explicaciones nombran rutas que el código ya no usa.
const entrypoint = read("backend/scripts/backup-entrypoint.sh")
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .join("\n");

/** Bloque del servicio `backup` (hasta el siguiente servicio o sección de primer nivel). */
function backupService(): string {
  const start = prod.indexOf("\n  backup:");
  expect(start, "servicio backup").toBeGreaterThan(-1);
  const rest = prod.slice(start + 1);
  const end = rest.slice(1).search(/\n(?:\S|\s{2}[a-z][\w-]*:\s*\n)/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

/** Lista YAML simple bajo una clave del servicio (`cap_add:` → ["SETUID", …]). */
function yamlList(block: string, key: string): string[] {
  const match = block.match(new RegExp(`\\n\\s{4}${key}:\\n((?:\\s{6}-\\s*\\S+\\n)+)`));
  if (!match) return [];
  return [...match[1]!.matchAll(/-\s*(\S+)/g)].map((m) => m[1]!);
}

describe("docker-compose.prod.yml: servicio backup", () => {
  const block = backupService();

  it("sigue sin privilegios: cap_drop ALL y no-new-privileges", () => {
    expect(yamlList(block, "cap_drop")).toContain("ALL");
    expect(block).toContain("no-new-privileges:true");
  });

  it("devuelve SOLO SETUID y SETGID, que crond necesita para lanzar cada tarea", () => {
    expect(yamlList(block, "cap_add").sort()).toEqual(["SETGID", "SETUID"]);
  });

  it("construye una imagen local con las dependencias horneadas y no la busca en un registro", () => {
    expect(block).toContain("image: hwe-backup:prod");
    expect(block).toMatch(/\n {4}build:\n {6}context: \.\/backend\/docker\/backup\n/);
    // Con `if_not_present`/`missing`, Compose intentaría bajar una etiqueta que
    // solo existe en el servidor; `build` la reconstruye desde el Dockerfile.
    expect(block).toContain("pull_policy: build");

    const dockerfile = read("backend/docker/backup/Dockerfile");
    expect(dockerfile).toMatch(/FROM alpine:3\.23/);
    expect(dockerfile).toMatch(/RUN apk add --no-cache mariadb-client jq/);
  });

  it("solo está en la red interna data (el contenedor no necesita Internet)", () => {
    const networks = block.match(/\n {4}networks:\n((?: {6}- *\w+\n)+)/);
    const items = networks
      ? [...networks[1]!.matchAll(/- *(\w+)/g)].map((match) => match[1]!)
      : [];

    expect(items).toEqual(["data"]);
  });

  it("trae age y rclone horneados (cifrado y copia fuera del servidor)", () => {
    expect(read("backend/docker/backup/Dockerfile")).toMatch(
      /RUN apk add --no-cache mariadb-client jq age rclone/,
    );
  });

  it("pasa al contenedor el cifrado, el remoto y su retención (vacíos por defecto)", () => {
    expect(block).toContain('BACKUP_AGE_RECIPIENTS: "${BACKUP_AGE_RECIPIENTS:-}"');
    expect(block).toContain('BACKUP_RCLONE_REMOTE: "${BACKUP_RCLONE_REMOTE:-}"');
    expect(block).toContain(
      'BACKUP_REMOTE_RETAIN_DAYS: "${BACKUP_REMOTE_RETAIN_DAYS:-30}"',
    );
    const envProd = read(".env.prod.example");
    for (const name of [
      "BACKUP_AGE_RECIPIENTS",
      "BACKUP_RCLONE_REMOTE",
      "BACKUP_REMOTE_RETAIN_DAYS",
    ]) {
      expect(envProd).toMatch(new RegExp(`^${name}=`, "m"));
    }
  });

  it("pasa el directorio de trabajo del cifrado (vacío: /tmp del contenedor, nunca ./backups)", () => {
    expect(block).toContain('BACKUP_WORK_DIR: "${BACKUP_WORK_DIR:-}"');
    expect(read(".env.prod.example")).toMatch(/^# BACKUP_WORK_DIR=$/m);
  });
});

describe("docker-compose.backup-offsite.yml: la salida a Internet es opt-in y solo del backup", () => {
  const layer = read("docker-compose.backup-offsite.yml");

  it("solo toca el servicio backup", () => {
    const services = layer.slice(
      layer.indexOf("\nservices:\n"),
      layer.indexOf("\nnetworks:\n"),
    );
    expect([...services.matchAll(/^ {2}([a-z][\w-]*):$/gm)].map((m) => m[1])).toEqual([
      "backup",
    ]);
  });

  it("le añade una red propia con salida y conserva `data`", () => {
    expect(layer).toMatch(/\n {4}networks:\n {6}- data\n {6}- backup-egress\n/);
    expect(layer).toMatch(/\nnetworks:\n {2}backup-egress:\n {4}driver: bridge\n/);
    // Ninguna red de la pila (`app`, `edge`) entra en el contenedor de copias.
    expect(layer).not.toMatch(/- (app|edge)\n/);
  });

  it("monta la configuración de rclone en solo lectura, fuera de git", () => {
    expect(layer).toContain("${BACKUP_RCLONE_CONFIG_DIR:-./rclone}:/config/rclone:ro");
    expect(layer).toContain("RCLONE_CONFIG: /config/rclone/rclone.conf");
    expect(read(".gitignore")).toMatch(/^\/rclone\/$/m);
  });

  it("CI valida la base con la capa", () => {
    expect(read(".github/workflows/ci.yml")).toContain(
      "docker compose -f docker-compose.prod.yml -f docker-compose.backup-offsite.yml config --quiet",
    );
  });
});

describe("backup-entrypoint.sh: arranca con los scripts montados en solo lectura", () => {
  // El compose monta los scripts con `:ro`. Un `chmod +x` sobre un archivo de un montaje
  // de solo lectura falla SIEMPRE (EROFS); con `set -e` el entrypoint moría al arrancar y
  // el contenedor entraba en bucle de reinicios. Por eso no hay ninguna orden chmod (los
  // comentarios que la nombran no cuentan): los scripts ya llegan +x versionados en git.
  it("no ejecuta chmod sobre los scripts montados", () => {
    expect(entrypoint).not.toMatch(/^\s*chmod\s/m);
  });

  // Las perillas que documentan UPGRADE y los scripts solo llegan al contenedor si el
  // compose las pasa: sin esto, ponerlas en el `.env` no hacía nada.
  it("pasa al contenedor la hora de la copia y la edad máxima del lock", () => {
    const dev = read("docker-compose.yml");
    for (const compose of [prod, dev]) {
      expect(compose).toContain('BACKUP_HOUR_UTC:     "${BACKUP_HOUR_UTC:-3}"');
      expect(compose).toContain(
        'HWE_BACKUP_LOCK_MAX_AGE_MIN: "${HWE_BACKUP_LOCK_MAX_AGE_MIN:-360}"',
      );
    }
    const envProd = read(".env.prod.example");
    expect(envProd).toMatch(/^BACKUP_HOUR_UTC=/m);
    expect(envProd).toMatch(/^HWE_BACKUP_LOCK_MAX_AGE_MIN=/m);
  });

  it("los scripts siguen montándose :ro (no se aflojan permisos)", () => {
    expect(prod).toMatch(/\.\/backend\/scripts:\/opt\/hwe\/scripts:ro/);
  });

  // Un bind mount de un ARCHIVO fija su inodo: `git reset --hard` (el CD) lo sustituye
  // por otro y el contenedor seguía ejecutando la versión vieja hasta recrearse (en
  // producción, scripts de hacía semanas, sin la configuración del panel). Se monta la
  // carpeta, que siempre ve los archivos actuales.
  it("monta la CARPETA de scripts, no cada archivo suelto, en producción y en desarrollo", () => {
    const dev = read("docker-compose.yml");
    for (const compose of [prod, dev]) {
      expect(compose).not.toMatch(/backend\/scripts\/backup-[\w-]+\.sh:/);
      expect(compose).toContain(
        'entrypoint: ["/bin/sh", "/opt/hwe/scripts/backup-entrypoint.sh"]',
      );
    }
  });
});

describe("backup-entrypoint.sh", () => {
  // El cron programado y el watcher de "Backup ahora" escriben al stdout del proceso 1, que
  // es lo que lee `docker logs hwe_backup` (un archivo interno sería invisible y efímero); el
  // resultado de cada corrida también queda en hwe-backup-status.json, que lee el panel.
  it("programa el cron y el watcher del disparador manual", () => {
    expect(entrypoint).toMatch(/backup-cron\.sh scheduled %s/);
    expect(entrypoint).toMatch(/backup-trigger-watch\.sh %s/);
    expect(entrypoint).toContain("CRON_LOG='>> /proc/1/fd/1 2>&1'");
    // Las rutas salen de la carpeta montada, no de un `/usr/local/bin` que ya no existe.
    expect(entrypoint).toContain("$SCRIPTS_DIR");
    expect(entrypoint).not.toContain("/usr/local/bin/backup");
  });

  it("la salida de las copias NO va a un archivo interno del contenedor", () => {
    expect(entrypoint).not.toMatch(/>>\s*\/var\/log\/backup\.log/);
  });

  it("el `apk add` es solo un respaldo: primero comprueba los binarios y falla claro si faltan", () => {
    const apk = entrypoint.indexOf("apk add");
    const check = entrypoint.indexOf("command -v mysqldump");

    expect(check, "debe comprobar si mysqldump/mariadb-dump existe").toBeGreaterThan(
      -1,
    );
    expect(
      apk,
      "no debe instalar en cada arranque como camino principal",
    ).toBeGreaterThan(check);
    expect(entrypoint).toContain("Faltan dependencias");
    expect(entrypoint).toMatch(/exit 1/);
  });
});
