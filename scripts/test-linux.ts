/**
 * The tests of the executor and the supervisor on Linux, from any machine with Docker:
 * `pnpm test:linux`. Some of them run only there (file modes, process groups, links, two renames
 * onto one file at once), and the CI that would run them does not run here. They run in the Node
 * of devEngines, in a copy of the working tree without its node_modules (built for this machine),
 * against the infrastructure of `pnpm infra:up`, whose network the container joins.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  devEngines: { runtime: { version: string } };
  packageManager: string;
};

// What git sees of the working tree, uncommitted changes included, and the .env of the executor,
// which names Postgres and Valkey for its tests of Dev.
const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  {
    cwd: root,
    encoding: "utf8",
  },
)
  .split("\0")
  .filter((file) => file !== "" && existsSync(join(root, file)));
if (existsSync(join(root, "apps/executor/.env")) && !files.includes("apps/executor/.env")) {
  files.push("apps/executor/.env");
}

// As root: pnpm, then the copy, given to the user the tests run as. Not root, as in CI: root
// would pass the tests of file modes whatever they are.
const script = `
set -euo pipefail
npm install --global --silent ${manifest.packageManager}
mkdir /work
tar -C /work -xf -
# Postgres and Valkey by their names on the network of docker/compose.yaml, which publishes their
# ports on the loopback of the host alone.
if [ -f /work/apps/executor/.env ]; then
  sed -i -E -e 's#(@|//)(localhost|127\\.0\\.0\\.1):5432#\\1postgres:5432#g' \\
    -e 's#(@|//)(localhost|127\\.0\\.0\\.1):6379#\\1valkey:6379#g' /work/apps/executor/.env
fi
chown -R node:node /work
su node -c 'cd /work && pnpm install --frozen-lockfile --ignore-scripts && pnpm --filter @repo/executor --filter @repo/supervisor --workspace-concurrency=1 --no-bail run test'
`;

// The files go in on the standard input, as an archive: a bind mount needs a path the engine
// sees, which an engine in WSL or on another machine does not.
const archive = spawn("tar", ["--null", "--files-from=-", "-cf", "-"], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
});
archive.stdin.end(`${files.join("\0")}\0`);
const container = spawn(
  "docker",
  [
    "run",
    "--rm",
    "--interactive",
    // The network of docker/compose.yaml, named after its project.
    "--network",
    "nocode-platform_default",
    `node:${manifest.devEngines.runtime.version}`,
    "bash",
    "-c",
    script,
  ],
  { stdio: [archive.stdout, "inherit", "inherit"] },
);
container.on("error", (error) => {
  console.error(`Docker could not start: ${error.message}`);
  process.exitCode = 1;
});
container.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
