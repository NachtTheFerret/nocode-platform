import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { chained, type SnapshotFile, UnknownHistory, without } from "#src/migration-history";

const ORIGIN = "00000000-0000-0000-0000-000000000000";

const column = (table: string, name: string, type = "text") => ({
  op: "create",
  row: { schema: "public", table, name, type, entityType: "columns" },
});
const table = (name: string) => ({ schema: "public", name, entityType: "tables" });

/** The first migration, `init`, with a table `a`. */
const init = {
  path: "m/01_init/snapshot.json",
  raw: { type: "base", version: "9", dialect: "postgres", id: "init", prevIds: [ORIGIN] },
  ddl: [table("a")],
};
const file = (
  name: string,
  prevIds: string[],
  deltas: unknown[],
  over: Record<string, unknown> = {},
): SnapshotFile => ({
  path: `m/${name}/snapshot.json`,
  text: JSON.stringify(
    {
      type: "diff",
      version: "9",
      dialect: "postgres",
      id: name,
      prevIds,
      footprints: [],
      deltas,
      ...over,
    },
    null,
    2,
  ),
});
const first: SnapshotFile = {
  path: init.path,
  text: JSON.stringify({ ...init.raw, footprints: [], ddl: init.ddl }, null, 2),
};

/** What each snapshot rewritten follows, and the columns it makes. */
const read = (changes: { path: string; content: string }[]) =>
  changes.map(({ path, content }) => {
    const { prevIds, deltas } = JSON.parse(content) as {
      prevIds: string[];
      deltas: ReturnType<typeof column>[];
    };
    return [
      basename(path.slice(0, -"/snapshot.json".length)),
      prevIds,
      deltas.map((delta) => delta.row?.name),
    ];
  });

describe("the migrations put one after the other (test of 2026-12-15, L1)", () => {
  it("makes the second of two branches follow the first, and leaves the rest as it is", () => {
    const changes = chained([
      file("03_b", ["init"], [column("a", "y")]),
      first,
      file("02_a", ["init"], [column("a", "x")]),
    ]);
    expect(read(changes)).toEqual([["03_b", ["02_a"], ["y"]]]);
    // As drizzle-kit writes it: the diff of the commit is the line it changes.
    expect(changes[0]!.content).toBe(
      file("03_b", ["init"], [column("a", "y")]).text!.replace('"init"', '"02_a"'),
    );
  });

  it("orders two branches of several migrations by name, as a new database applies them", () => {
    const changes = chained([
      first,
      file("02_a", ["init"], []),
      file("03_b", ["init"], []),
      file("04_a", ["02_a"], []),
      file("05_b", ["03_b"], []),
    ]);
    expect(read(changes)).toEqual([
      ["03_b", ["02_a"], []],
      ["04_a", ["03_b"], []],
      ["05_b", ["04_a"], []],
    ]);
  });

  it("leaves alone what is settled: no two branches, or two that a later migration follows both", () => {
    const merged = [
      first,
      file("02_a", ["init"], []),
      file("03_b", ["init"], []),
      file("04_c", ["03_b", "02_a"], []),
    ];
    expect(chained([])).toEqual([]);
    expect(chained([first])).toEqual([]);
    expect(chained(merged)).toEqual([]);
    // The case of the test: a fourth that still follows the first, after the two settled.
    expect(
      read(chained([...merged, file("05_d", ["init"], [column("a", "z")])])).map(([name]) => name),
    ).toEqual(["03_b", "04_c", "05_d"]);
  });

  it("keeps what the first made when the second makes it too, the same or otherwise", () => {
    expect(
      read(
        chained([
          first,
          file("02_a", ["init"], [column("a", "x"), column("a", "y", "varchar(200)")]),
          file("03_b", ["init"], [column("a", "x"), column("a", "y"), column("a", "z")]),
        ]),
      ),
    ).toEqual([["03_b", ["02_a"], ["z"]]]);
  });

  it("keeps a thing made again once it was dropped or renamed, with what its table held", () => {
    const key = (type: string, ...names: string[]) => `${type}\0${JSON.stringify(names)}`;
    const made = { op: "create", row: table("a") };
    const open = file("02_a", ["init"], [column("a", "x")]);
    const again = [made, column("a", "x")];
    for (const gone of [
      { op: "drop", key: key("tables", "public", "a") },
      { op: "rename", key: key("tables", "public", "a"), set: { name: "b" } },
    ]) {
      const changes = chained([first, open, file("03_b", ["init"], [gone, ...again])]);
      expect(JSON.parse(changes[0]!.content).deltas).toEqual([gone, ...again]);
    }
    // Altered, it is still there.
    const altered = { op: "alter", key: key("columns", "public", "a", "x"), set: { type: "int" } };
    expect(
      JSON.parse(
        chained([first, open, file("03_b", ["init"], [altered, column("a", "x")])])[0]!.content,
      ).deltas,
    ).toEqual([altered]);
  });

  it("refuses a history it does not know, and names the file", () => {
    const open = [file("02_a", ["init"], []), file("03_b", ["init"], [])];
    const refused = (files: SnapshotFile[], path: string) => {
      expect(() => chained(files)).toThrow(UnknownHistory);
      expect(() => chained(files)).toThrow(path);
    };
    refused([first, { path: "m/02_a/snapshot.json", text: null }], "m/02_a/snapshot.json");
    refused([first, { path: "m/02_a/snapshot.json", text: "{" }], "m/02_a/snapshot.json");
    refused([first, ...open, file("04_c", [], [], { version: "8" })], "m/04_c");
    refused([first, ...open, file("04_c", ["init"], [{ op: "merge" }])], "m/04_c");
    // The one it follows was deleted, or comes after it.
    refused([first, ...open, file("04_c", ["gone"], [])], "m/04_c");
    refused([first, file("02_a", ["03_b"], []), file("03_b", ["init"], [])], "m/02_a");
    // Two projects in one.
    refused([first, { ...first, path: "m/02_init/snapshot.json" }], "m/02_init");
    refused(
      [first, { path: "m/02_init/snapshot.json", text: first.text!.replace('"init"', '"two"') }],
      "m/02_init",
    );
  });
});

describe("the history without some migrations (test of 2026-12-15, L6)", () => {
  it("leaves alone those before the ones that go, the last", () => {
    const files = [first, file("02_a", ["init"], []), file("03_b", ["02_a"], [])];
    expect(without(files, new Set(["03_b"]))).toEqual([]);
    expect(without(files, new Set(["01_init", "02_a", "03_b"]))).toEqual([]);
  });

  it("makes one that stays follow what those that go followed, once", () => {
    const files = [
      first,
      file("02_a", ["init"], []),
      file("03_b", ["02_a"], []),
      file("04_c", ["init"], []),
      file("05_d", ["04_c", "03_b"], [column("a", "x")]),
      file("06_e", ["05_d"], []),
    ];
    expect(read(without(files, new Set(["02_a", "03_b"])))).toEqual([
      ["05_d", ["04_c", "init"], ["x"]],
    ]);
    expect(read(without(files, new Set(["02_a", "03_b", "04_c"])))).toEqual([
      ["05_d", ["init"], ["x"]],
    ]);
  });

  it("refuses to remove the first one alone", () => {
    expect(() => without([first, file("02_a", ["init"], [])], new Set(["01_init"]))).toThrow(
      UnknownHistory,
    );
  });
});

/** With the drizzle-kit the projects have: what it writes, and refuses, changes with it. */
describe("drizzle-kit on a history put in a row", { timeout: 60_000 }, () => {
  let root: string;
  beforeEach(async () => {
    // Within the package: drizzle-kit and the schema find drizzle-orm from there.
    root = await mkdtemp("node_modules/.history-");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const migrations = () => readdir(join(root, "migrations"));

  const snapshots = async () =>
    Promise.all(
      (await migrations()).map(async (folder) => {
        const path = join(root, "migrations", folder, "snapshot.json");
        return { path: path.replaceAll("\\", "/"), text: await readFile(path, "utf8") };
      }),
    );

  /** Runs `drizzle-kit generate` on a table `a` of these columns: its code, and what it says. */
  async function generate(columns: string, name: string) {
    await writeFile(
      join(root, "schema.ts"),
      `import { integer, snakeCase, text, uuid, varchar } from "drizzle-orm/pg-core";\n` +
        `export const uses = [integer, text, varchar];\n` +
        `export const aTable = snakeCase.table("a", { id: uuid().primaryKey(), ${columns} });\n`,
    );
    await writeFile(
      join(root, "kit.config.ts"),
      `export default { dialect: "postgresql", schema: "./${root.replaceAll("\\", "/")}/schema.ts", out: "./${root.replaceAll("\\", "/")}/migrations" };\n`,
    );
    const before = new Set(await migrations().catch(() => []));
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        "node_modules/drizzle-kit/bin.cjs",
        "generate",
        "--config",
        join(root, "kit.config.ts"),
        "--name",
        "auto",
      ],
      { encoding: "utf8", input: "" },
    );
    const [made] = (await migrations().catch(() => [])).filter((folder) => !before.has(folder));
    // Its date is the second it ran at: ordered by hand, as days apart.
    if (made) await rename(join(root, "migrations", made), join(root, "migrations", name));
    return { status, output: stdout + stderr, made: made !== undefined };
  }

  it("writes migrations again, where it refused them all for two that add one column", async () => {
    await generate("", "20260101000000_init");
    await generate("remarque: varchar({ length: 200 })", "20260102000000_one");
    // The other branch, which has not the first one's migration.
    await rename(join(root, "migrations", "20260102000000_one"), join(root, "aside"));
    await generate("remarque: text(), autre: integer()", "20260103000000_two");
    await rename(join(root, "aside"), join(root, "migrations", "20260102000000_one"));

    const merged = "remarque: text(), autre: integer(), encore: text()";
    const refused = await generate(merged, "20260104000000_three");
    expect(refused).toMatchObject({ status: 1, made: false });
    expect(refused.output).toContain("Conflicting migrations detected");

    const changes = chained(await snapshots());
    expect(changes.map(({ path }) => path.split("/").at(-2))).toEqual(["20260103000000_two"]);
    for (const { path, content } of changes) await writeFile(path, content);

    expect(await generate(merged, "20260104000000_three")).toMatchObject({ status: 0, made: true });
    const sql = await readFile(
      join(root, "migrations", "20260104000000_three", "migration.sql"),
      "utf8",
    );
    // What is new, and the column made twice, as the tables have it: the first one made it.
    expect(sql).toContain('ADD COLUMN "encore" text');
    expect(sql).toContain('ALTER COLUMN "remarque" SET DATA TYPE text');
    expect(sql).not.toContain("autre");
    // Nothing is left to write.
    expect(await generate(merged, "20260105000000_four")).toMatchObject({ status: 0, made: false });
  });

  it("writes what is missing once those that block Dev are gone, one merged since kept (L6)", async () => {
    await generate("", "20260101000000_init");
    await generate("remarque: text().notNull()", "20260102000000_blocks");
    await rename(join(root, "migrations", "20260102000000_blocks"), join(root, "aside"));
    await generate("autre: integer()", "20260103000000_merged");
    await rename(join(root, "aside"), join(root, "migrations", "20260102000000_blocks"));
    // The change undone: it follows the two.
    expect(await generate("autre: integer()", "20260104000000_undone")).toMatchObject({
      status: 0,
      made: true,
    });

    const gone = new Set(["20260102000000_blocks", "20260104000000_undone"]);
    expect(without(await snapshots(), gone)).toEqual([]);
    for (const name of gone) {
      await rm(join(root, "migrations", name), { recursive: true });
    }

    // Undone, nothing is missing; what the tables gain since comes alone.
    const again = "20260105000000_again";
    expect(await generate("autre: integer()", again)).toMatchObject({ status: 0, made: false });
    expect(await generate("autre: integer(), encore: text()", again)).toMatchObject({
      status: 0,
      made: true,
    });
    const sql = join(root, "migrations", again, "migration.sql");
    expect((await readFile(sql, "utf8")).trim()).toBe('ALTER TABLE "a" ADD COLUMN "encore" text;');
  });
});
