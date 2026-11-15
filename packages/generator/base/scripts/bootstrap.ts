// pnpm bootstrap: what a fresh clone needs to run. The .env files, with passwords of their own,
// the containers of Postgres and Valkey, and the migrations. Run again, it keeps what exists.
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

const root = join(import.meta.dirname, "..");

function run(command: string) {
  console.log(`$ ${command}`);
  execSync(command, { cwd: root, stdio: "inherit" });
}

/** The folders with a .env.example: docker, and the apps and packages that read one. */
function envFolders() {
  const workspaces = ["apps", "packages"].flatMap((parent) =>
    readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`),
  );
  return ["docker", ...workspaces].filter((folder) =>
    existsSync(join(root, folder, ".env.example")),
  );
}

// The passwords of an existing docker/.env are kept: the volume of the database was made with them.
const dockerEnv = join(root, "docker", ".env");
const known = existsSync(dockerEnv) ? parseEnv(readFileSync(dockerEnv, "utf8")) : {};
const secret = () => randomBytes(24).toString("hex");
const postgres = known.POSTGRES_PASSWORD ?? secret();
const readWrite = known.APP_RW_PASSWORD ?? secret();
const readOnly = known.APP_RO_PASSWORD ?? secret();

/**
 * The key of the admin API, in development: the same for every app, as the console of the
 * platform links Local with one key; the one an app already has, or a new one. In
 * production, each app is given its own by its host.
 */
const ADMIN_KEY = /^ADMIN_API_KEY=(.*)$/m;
const localKey =
  envFolders()
    .map((folder) => join(root, folder, ".env"))
    .filter((path) => existsSync(path))
    .map((path) => ADMIN_KEY.exec(readFileSync(path, "utf8"))?.[1]?.trim() ?? "")
    .find((key) => key !== "") ?? secret();

for (const folder of envFolders()) {
  const target = join(root, folder, ".env");
  const example = readFileSync(join(root, folder, ".env.example"), "utf8");
  if (existsSync(target)) {
    // An app made before the admin API gets its key, and keeps the rest; one made when each app
    // had a key of its own takes that of the others. A key left empty on purpose closes the admin
    // API: it stays so.
    const kept = readFileSync(target, "utf8");
    const key = ADMIN_KEY.exec(kept)?.[1]?.trim();
    if (ADMIN_KEY.test(example) && key === undefined) {
      writeFileSync(target, `${kept.trimEnd()}\nADMIN_API_KEY=${localKey}\n`);
      console.log(`Added the key of the admin API to ${folder}/.env`);
    } else if (key !== undefined && key !== "" && key !== localKey) {
      writeFileSync(target, kept.replace(ADMIN_KEY, `ADMIN_API_KEY=${localKey}`));
      console.log(`Gave ${folder}/.env the key of the admin API of the other apps`);
    } else {
      console.log(`Kept ${folder}/.env`);
    }
    continue;
  }
  const env = example
    .replace(ADMIN_KEY, `ADMIN_API_KEY=${localKey}`)
    .replace(/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${postgres}`)
    .replace(/^APP_RW_PASSWORD=.*$/m, `APP_RW_PASSWORD=${readWrite}`)
    .replace(/^APP_RO_PASSWORD=.*$/m, `APP_RO_PASSWORD=${readOnly}`)
    .replaceAll(/\/\/app_rw:[^@]*@/g, `//app_rw:${readWrite}@`)
    .replaceAll(/\/\/app_ro:[^@]*@/g, `//app_ro:${readOnly}@`);
  writeFileSync(target, env);
  console.log(`Created ${folder}/.env`);
}

run("pnpm infra:up");
// Again: it brings back the database of the tests if it was dropped, and leaves what exists.
run(
  "docker compose -f docker/compose.yaml exec -T postgres /docker-entrypoint-initdb.d/02-test-database.sh",
);
const migrations = join(root, "packages", "db", "migrations");
const hasMigrations =
  existsSync(migrations) &&
  readdirSync(migrations, { withFileTypes: true }).some((entry) => entry.isDirectory());
if (!hasMigrations) {
  run("pnpm --filter @repo/db db:generate --name init");
}
run("pnpm --filter @repo/db db:migrate");
run("pnpm --filter @repo/db db:migrate:test");
console.log("\nReady: pnpm turbo run dev.");
console.log(
  "The key of the admin API is ADMIN_API_KEY, the same in the .env of each app: the console of the platform links Local with it.",
);
