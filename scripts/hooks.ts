/**
 * What lefthook checks before a commit is made (lefthook.yml): the rules of AGENTS.md that a
 * machine can see. `node scripts/hooks.ts env <files…>` refuses a `.env` file among the staged
 * ones; `node scripts/hooks.ts commit-msg <file>` refuses a message that is not a Conventional
 * Commit scoped by workspace.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** The files a commit must not hold: `.env`, `.env.local`, `.env.prod`…, but not the examples. */
export function envFiles(paths: readonly string[]) {
  return paths.filter((path) => {
    const name = basename(path.replaceAll("\\", "/"));
    return name.startsWith(".env") && !/^\.env\.example(\.hbs)?$/.test(name);
  });
}

const TYPES = ["feat", "fix", "refactor", "perf", "test", "docs", "chore", "build", "ci", "style"];
const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^()]*)\))?!?: (?<subject>\S.*)$/;
const MAX_HEADER = 72;

/** The scopes a commit may take: the workspaces, named without `@repo/` (`api`, `web`…). */
export function workspaceScopes(root: string) {
  const scopes = new Set<string>();
  for (const folder of ["apps", "packages", "tooling"]) {
    const dir = join(root, folder);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const manifest = join(dir, entry.name, "package.json");
      if (!entry.isDirectory() || !existsSync(manifest)) continue;
      const { name } = JSON.parse(readFileSync(manifest, "utf8")) as { name?: string };
      if (name) scopes.add(name.replace(/^@repo\//, ""));
    }
  }
  return scopes;
}

/**
 * What is wrong with a commit message, by the rules of AGENTS.md, in English as git says it;
 * nothing for a message git writes itself (a merge, a revert, a fixup).
 */
export function commitMessageProblems(message: string, scopes: ReadonlySet<string>) {
  // As git keeps it: no comment lines, nothing under the scissors of `commit -v`.
  const kept = message.split(/^# -+ >8 -+$/m)[0]!;
  const lines = kept.split(/\r?\n/).filter((line) => !line.startsWith("#"));
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  const header = lines[0] ?? "";
  if (/^(Merge|Revert) /.test(header) || /^(fixup|squash|amend)! /.test(header)) {
    return [];
  }
  const problems: string[] = [];
  const parsed = HEADER.exec(header);
  if (!parsed) {
    return [
      `"${header}" is not a Conventional Commit: type(scope): subject, as "fix(web): keep the page when a refetch fails"`,
    ];
  }
  const { type, scope } = parsed.groups!;
  if (!TYPES.includes(type!)) {
    problems.push(`"${type}" is not a type: ${TYPES.join(", ")}`);
  }
  if (scope !== undefined) {
    const unknown = scope
      .split(",")
      .map((one) => one.trim())
      .filter((one) => !scopes.has(one));
    if (unknown.length > 0) {
      problems.push(
        `"${unknown.join(", ")}" is not a workspace; the scope is a workspace without @repo/ (${[...scopes].sort().join(", ")}), or none`,
      );
    }
  }
  if (header.length > MAX_HEADER) {
    problems.push(`the subject line has ${header.length} characters, ${MAX_HEADER} at most`);
  }
  if (lines.length > 1 && lines[1]!.trim() !== "") {
    problems.push("a blank line goes between the subject and the body");
  }
  return problems;
}

function main([command, ...args]: string[]) {
  if (command === "env") {
    const found = envFiles(args);
    if (found.length > 0) {
      console.error(
        `These files hold secrets and stay out of git (AGENTS.md): ${found.join(", ")}.\n` +
          "Unstage them with git restore --staged; only .env.example goes in, with dummy values.",
      );
      return 1;
    }
    return 0;
  }
  if (command === "commit-msg" && args[0]) {
    const problems = commitMessageProblems(
      readFileSync(args[0], "utf8"),
      workspaceScopes(join(import.meta.dirname, "..")),
    );
    if (problems.length > 0) {
      console.error(
        `The commit message breaks the rules of AGENTS.md:\n- ${problems.join("\n- ")}`,
      );
      return 1;
    }
    return 0;
  }
  console.error("Usage: node scripts/hooks.ts env <files…> | commit-msg <file>");
  return 2;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
