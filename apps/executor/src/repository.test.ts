import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runCommand } from "#src/command";
import { InvalidRequest } from "#src/names";
import { type Change, type Git, gitPrefix, NotFound, Repository, TooLarge } from "#src/repository";

let root: string;
let dir: string;

/** git as the executor runs it on the repository of a project. */
const git: Git = (args, options = {}) =>
  runCommand("git", [...gitPrefix(dir), ...args], { cwd: root, timeoutMs: 30_000, ...options });

const text = async (args: string[], options: Parameters<Git>[1] = {}) =>
  (await git(args, options)).stdout.toString().trim();

type Entry = { path: string; mode?: string; content?: string | Buffer; sha?: string };

const TYPES: Record<string, string> = { "100644": "blob", "120000": "blob", "160000": "commit" };

/**
 * The tree of entries, made by `git mktree` rather than through an index: Git for Windows leaves
 * out of an index a name Windows cannot hold (`a:b`, `a `), which a push from Linux brings.
 */
async function treeOf(entries: Entry[]): Promise<string> {
  const lines: string[] = [];
  const folders = new Map<string, Entry[]>();
  for (const entry of entries) {
    const [name, ...rest] = entry.path.split("/");
    if (rest.length > 0) {
      folders.set(name!, [...(folders.get(name!) ?? []), { ...entry, path: rest.join("/") }]);
      continue;
    }
    const mode = entry.mode ?? "100644";
    const sha =
      entry.sha ?? (await text(["hash-object", "-w", "--stdin"], { input: entry.content ?? "" }));
    lines.push(`${mode} ${TYPES[mode]} ${sha}\t${name}`);
  }
  for (const [name, below] of folders) lines.push(`040000 tree ${await treeOf(below)}\t${name}`);
  // A submodule's commit is not in the repository.
  return text(["mktree", "-z", "--missing"], { input: `${lines.join("\0")}\0` });
}

/**
 * Commits entries on a branch as a push would leave them, links and submodules included: what
 * the executor's own commits cannot write. The commit holds these entries alone.
 */
async function commitEntries(branch: string, entries: Entry[]) {
  const tree = await treeOf(entries);
  const parent = await new Repository(dir, git).head(branch);
  const commit = await text(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "x"], {
    env: {
      GIT_AUTHOR_NAME: "Grace",
      GIT_AUTHOR_EMAIL: "grace@example.com",
      GIT_COMMITTER_NAME: "Grace",
      GIT_COMMITTER_EMAIL: "grace@example.com",
    },
  });
  await git(["update-ref", `refs/heads/${branch}`, commit]);
  return commit;
}

/**
 * The repository, read through a git that counts its processes and the bytes they wrote, and may
 * do something once git first answers. A conversation's bytes count as they are read.
 */
function watched(afterFirstAnswer?: () => Promise<void>) {
  const seen = { processes: 0, bytes: 0 };
  let answered = false;
  const firstAnswer = async () => {
    if (answered) return;
    answered = true;
    await afterFirstAnswer?.();
  };
  const counting: Git = async (args, options = {}) => {
    seen.processes += 1;
    const { converse } = options;
    const result = await git(args, {
      ...options,
      ...(converse && {
        converse: (conversation) =>
          converse({
            write: (input) => conversation.write(input),
            line: async () => {
              const line = await conversation.line();
              seen.bytes += Buffer.byteLength(line) + 1;
              await firstAnswer();
              return line;
            },
            bytes: async (size) => {
              const bytes = await conversation.bytes(size);
              seen.bytes += bytes.length;
              return bytes;
            },
          }),
      }),
    });
    seen.bytes += result.stdout.length;
    await firstAnswer();
    return result;
  };
  return { repository: new Repository(dir, counting), seen };
}

/** A commit the repository does not hold, as that of any real submodule. */
const ELSEWHERE = "1234567890abcdef1234567890abcdef12345678";

/**
 * A git that answers as a recent one does (2.56), whichever runs the tests: `<commit> submodule`
 * for a submodule whose commit the repository lacks, where an older one says that its path is
 * missing.
 */
const recentGit: Git = async (args, options = {}) => {
  const said = (answer: string) =>
    answer.replaceAll(
      /^\S+:(?:vendor\/lib|flows\/a\.workflow\.ts) missing$/gm,
      `${ELSEWHERE} submodule`,
    );
  const { converse } = options;
  const result = await git(args, {
    ...options,
    ...(converse && {
      converse: (conversation) =>
        converse({
          write: (input) => conversation.write(input),
          line: async () => said(await conversation.line()),
          bytes: (size) => conversation.bytes(size),
        }),
    }),
  });
  return { ...result, stdout: Buffer.from(said(result.stdout.toString("latin1")), "latin1") };
};

const MAX = 2 * 1024 * 1024;
const files = {
  "src/a.ts": "export const a = 1;\n",
  "empty.txt": "",
  "exact.txt": "a".repeat(MAX),
  "over.txt": "a".repeat(MAX + 1),
  "logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]),
  "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9]),
  // Valid UTF-8 whose NUL comes after the 8,000 bytes looked at.
  "late-nul.txt": `${"a".repeat(8000)}\u0000b`,
  "nul-at-7999.txt": `${"a".repeat(7999)}\u0000`,
  // A CSV as Excel writes it: UTF-8 with a BOM.
  "bom.csv": Buffer.from([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xc3, 0xa9]),
} satisfies Record<string, string | Buffer>;

let head: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-repository-"));
  dir = join(root, "repo.git");
  await runCommand("git", ["init", "--bare", "--initial-branch=main", dir], {
    cwd: root,
    timeoutMs: 30_000,
  });
  const first = await commitEntries("main", [{ path: "README.md", content: "# Projet\n" }]);
  head = await commitEntries("main", [
    ...Object.entries(files).map(([path, content]) => ({ path, content })),
    { path: "link", mode: "120000", content: "src/a.ts" },
    { path: "vendor/lib", mode: "160000", sha: ELSEWHERE },
    // One whose commit it holds: the repository's own first commit.
    { path: "self", mode: "160000", sha: first },
  ]);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

// « Télécharger le code » of a project with no remote: no clone can get its code.
describe("the archive of a branch", () => {
  it("is a zip of the files of its head, each under the folder asked", async () => {
    const { repository } = watched();
    const archive = await repository.archive("main", "boutique-main", 50 * MAX);
    expect(archive.commit).toBe(await repository.head("main"));
    // A zip: its first local header, and the path of each file in its directory.
    expect(archive.bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    for (const path of ["src/a.ts", "logo.png", "exact.txt", "link"]) {
      expect(archive.bytes.includes(`boutique-main/${path}`)).toBe(true);
    }
    // README.md is in the first commit of main only.
    expect(archive.bytes.includes("README.md")).toBe(false);
  });

  it("says when the branch is not there, and refuses an archive over the limit", async () => {
    const { repository } = watched();
    await expect(repository.archive("nope", "boutique-nope", MAX)).rejects.toThrow(
      new NotFound("No branch nope"),
    );
    const error = await repository.archive("main", "boutique-main", 1024).catch((caught) => caught);
    expect(error).toBeInstanceOf(TooLarge);
    expect(error.message).toBe("The archive of main is over 1024 bytes");
  });
});

describe("a file of a branch", () => {
  it("reads with its blob, its size and the head's commit, in one git process", async () => {
    const { repository, seen } = watched();
    const file = await repository.readFile("main", "src/a.ts", MAX);
    expect(file).toEqual({
      path: "src/a.ts",
      sha: await text(["rev-parse", "main:src/a.ts"]),
      size: 20,
      commit: head,
      encoding: "utf-8",
      content: "export const a = 1;\n",
    });
    // Each process costs ~31 ms in the executor on Windows: five made a file 170 ms long.
    expect(seen.processes).toBe(1);
  });

  it("reads an empty file, and one of exactly the limit", async () => {
    const { repository } = watched();
    expect(await repository.readFile("main", "empty.txt", MAX)).toMatchObject({
      size: 0,
      encoding: "utf-8",
      content: "",
    });
    const exact = await repository.readFile("main", "exact.txt", MAX);
    expect(exact).toMatchObject({ size: MAX, encoding: "utf-8" });
    expect(exact.content).toHaveLength(MAX);
  });

  it("keeps the BOM of a text, so that it is written back as it was", async () => {
    const { repository } = watched();
    expect(await repository.readFile("main", "bom.csv", MAX)).toMatchObject({
      size: 8,
      encoding: "utf-8",
      content: "\uFEFFcafé",
    });
  });

  it("refuses a file one byte over the limit without reading it", async () => {
    const { repository, seen } = watched();
    const error = await repository.readFile("main", "over.txt", MAX).catch((caught) => caught);
    expect(error).toBeInstanceOf(TooLarge);
    expect(error.message).toBe(`over.txt is ${MAX + 1} bytes, over ${MAX}`);
    // Its size was asked, never its bytes.
    expect(seen.bytes).toBeLessThan(1024);
  });

  it("says when the branch or the file is not there", async () => {
    const { repository } = watched();
    await expect(repository.readFile("nope", "src/a.ts", MAX)).rejects.toThrow(
      new NotFound("No branch nope"),
    );
    // README.md is in the first commit of main, not in its head.
    for (const path of ["missing.ts", "src/missing.ts", "src/a.ts/b", "README.md"]) {
      const error = await repository.readFile("main", path, MAX).catch((caught) => caught);
      expect(error).toBeInstanceOf(NotFound);
      expect(error.message).toBe(`No file ${path} on main`);
    }
  });

  it("refuses a folder, and a submodule whose commit the repository holds", async () => {
    const { repository } = watched();
    for (const path of ["src", "self"]) {
      const error = await repository.readFile("main", path, MAX).catch((caught) => caught);
      expect(error).toBeInstanceOf(InvalidRequest);
      expect(error.message).toBe(`${path} is not a file`);
    }
    // A real submodule names a commit of another repository: git finds no object, no file.
    await expect(repository.readFile("main", "vendor/lib", MAX)).rejects.toThrow(
      new NotFound("No file vendor/lib on main"),
    );
  });

  it("finds no file where a submodule is, however git says so", async () => {
    await expect(
      new Repository(dir, recentGit).readFile("main", "vendor/lib", MAX),
    ).rejects.toThrow(new NotFound("No file vendor/lib on main"));
  });

  it("reads a link as the path it leads to", async () => {
    const { repository } = watched();
    expect(await repository.readFile("main", "link", MAX)).toMatchObject({
      sha: await text(["rev-parse", "main:link"]),
      size: 8,
      encoding: "utf-8",
      content: "src/a.ts",
    });
  });

  it("reads as binary a NUL byte in the first 8,000 bytes, or bytes that are not UTF-8", async () => {
    const { repository } = watched();
    for (const path of ["logo.png", "latin1.txt", "nul-at-7999.txt"]) {
      expect(await repository.readFile("main", path, MAX)).toMatchObject({
        encoding: "binary",
        content: null,
      });
    }
    const late = await repository.readFile("main", "late-nul.txt", MAX);
    expect(late).toMatchObject({ size: 8002, encoding: "utf-8" });
    expect(late.content?.endsWith("\u0000b")).toBe(true);
  });

  it("reads names with spaces, quotes and what git could read otherwise as names", async () => {
    const names = [
      "a b.txt",
      ` lead.txt`,
      `trail.txt `,
      `l'été "cité".txt`,
      "#hash.ts",
      "a:b.ts",
      "main@{1}.ts",
      "[a].ts",
      "x^{tree}",
    ];
    const commit = await commitEntries(
      "names",
      names.map((path) => ({ path, content: `<${path}>` })),
    );
    const { repository } = watched();
    for (const path of names) {
      expect(await repository.readFile("names", path, MAX)).toMatchObject({
        path,
        commit,
        content: `<${path}>`,
      });
    }
  });

  it("refuses, before git, a path with a line break or another control character", async () => {
    const { repository, seen } = watched();
    for (const path of ["a\nb", "a\rb", "a\tb", "a\u0000b", "../a", ".git/config", ""]) {
      await expect(repository.readFile("main", path, MAX)).rejects.toBeInstanceOf(InvalidRequest);
    }
    await expect(repository.readFile("a b", "src/a.ts", MAX)).rejects.toBeInstanceOf(
      InvalidRequest,
    );
    expect(seen.processes).toBe(0);
  });

  it("answers from one commit, though the branch moves once git has named its head", async () => {
    const before = await commitEntries("moving", [{ path: "a.ts", content: "before" }]);
    const after = await commitEntries("moving", [{ path: "a.ts", content: "after, longer" }]);
    await git(["update-ref", "refs/heads/moving", before]);
    // As a commit or a fetch of the executor does, which a read does not wait for, or as the code
    // of a project could, its user owning the repository.
    const { repository } = watched(async () => {
      await git(["update-ref", "refs/heads/moving", after]);
    });
    expect(await repository.readFile("moving", "a.ts", MAX)).toMatchObject({
      commit: before,
      sha: await text(["rev-parse", `${before}:a.ts`]),
      size: 6,
      content: "before",
    });
    expect(await new Repository(dir, git).head("moving")).toBe(after);
  });
});

describe("the workflow files of a history", () => {
  it.each([
    ["the git that runs the tests", git],
    ["a recent git", recentGit],
  ])("are read past a submodule named as one, with %s", async (_, run) => {
    const branch = run === git ? "flows" : "flows-recent";
    const content = "export class B {}\n";
    const commit = await commitEntries(branch, [
      { path: "flows/a.workflow.ts", mode: "160000", sha: ELSEWHERE },
      { path: "flows/b.workflow.ts", content },
    ]);
    const repository = new Repository(dir, run);
    const histories = await repository.workflowHistory(
      commit,
      ["flows/a.workflow.ts", "flows/b.workflow.ts"],
      { commits: 10, perFile: 10, bytes: 1000 },
    );
    expect(histories.get("flows/a.workflow.ts")).toMatchObject([{ commit, text: null }]);
    expect(histories.get("flows/b.workflow.ts")).toMatchObject([{ commit, text: content }]);
    const found = await repository.findWorkflowFile(commit, (_path, read) => read === content, {
      commits: 10,
      bytes: 1000,
      batch: 10,
    });
    expect(found).toEqual({ path: "flows/b.workflow.ts", commit, text: content });
  });
});

describe("a commit of many files", () => {
  const author = { name: "Ada", email: "ada@example.com" };
  const commitOf = (repository: Repository, branch: string, changes: Change[]) =>
    repository.commit({ branch, parent: null, message: "Start", author, changes });
  const filesNamed = (count: number) =>
    Array.from({ length: count }, (_, at) => ({ path: `src/${at}.ts`, content: `// ${at}\n` }));

  it("writes them all in as many git processes as two", async () => {
    const two = watched();
    await commitOf(two.repository, "two", filesNamed(2));
    const many = watched();
    const { commit } = await commitOf(many.repository, "many", filesNamed(250));
    // Each process costs ~25 ms on Windows: one per file made the first commit of a project 5 s.
    expect(many.seen.processes).toBe(two.seen.processes);
    const listed = await text(["ls-tree", "-r", "--name-only", commit]);
    expect(listed.split("\n")).toHaveLength(250);
    expect(await text(["show", `${commit}:src/249.ts`])).toBe("// 249");
  });

  it("writes the bytes of each as they are, whatever they look like to git", async () => {
    const { repository } = watched();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 13, 10, 10, 0xff]);
    const contents: Record<string, Buffer> = {
      "empty.txt": Buffer.alloc(0),
      "no-line-feed.txt": Buffer.from("é"),
      // What git reads the files with would take these lines for its own, were they not counted.
      "commands.txt": Buffer.from("blob\nmark :1\ndata 3\nabc\nget-mark :1\ndone\n"),
      "crlf.txt": Buffer.from("a\r\nb\r\n"),
      "same-1.txt": Buffer.from("same\n"),
      "same-2.txt": Buffer.from("same\n"),
      "logo.png": bytes,
    };
    const { commit } = await commitOf(
      repository,
      "bytes",
      Object.entries(contents).map(([path, content]) =>
        path === "logo.png"
          ? { path, content: content.toString("base64"), encoding: "base64" as const }
          : { path, content: content.toString() },
      ),
    );
    for (const [path, content] of Object.entries(contents)) {
      expect((await git(["cat-file", "blob", `${commit}:${path}`])).stdout).toEqual(content);
    }
  });

  it("writes none for a commit that only deletes", async () => {
    const { repository } = watched();
    const { commit: parent } = await commitOf(repository, "deletes", filesNamed(2));
    const { commit } = await repository.commit({
      branch: "deletes",
      parent,
      message: "Delete",
      author,
      changes: [{ path: "src/0.ts", content: null }],
    });
    expect(await text(["ls-tree", "-r", "--name-only", commit])).toBe("src/1.ts");
  });
});
