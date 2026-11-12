import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { createDb, type Db } from "@repo/db";
import { freeSlug, SLUG_MAX, SLUG_PATTERN, slugOf } from "@repo/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apiEnv } from "#src/env";
import { KeyVault } from "#src/projects/key-vault";

// The migration of the applications lot runs on the owner's data, at the start of the API, with
// no way back (ADR 0005): it is played here on rows made as the tables were before it. In a
// schema of its own, in a transaction rolled back at the end: the tables of the tests, which the
// other files use, are not touched (ADR 0017 says why this test runs SQL of migrations itself).

const MIGRATIONS = join(import.meta.dirname, "../../../../packages/db/migrations");
const BEFORE = "20261110162019_projects-and-environments";
const LOT = [
  "20261111220343_applications",
  "20261111220350_applications-from-environments",
  "20261111220449_applications-done",
];
const SCHEMA = `migration_test_${process.pid}`;

const SECRET = "ab".repeat(32);
const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const vault = new KeyVault(apiEnv({ ...process.env, ENVIRONMENT_KEYS_SECRET: SECRET }));

/** One connection of the pool: the whole migration runs in its transaction. */
interface Client {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  release(): void;
}

/** The statements of a migration, as the migrator of Drizzle splits them. */
function statements(folder: string) {
  return readFileSync(join(MIGRATIONS, folder, "migration.sql"), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

/** A key as the platform sealed them before keys were bound: v1, with no binding. */
function sealedInVersion1(key: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(SECRET, "hex"), nonce);
  const data = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return ["v1", ...[nonce, cipher.getAuthTag(), data].map((part) => part.toString("base64"))].join(
    ".",
  );
}

/** The projects of before, in the order they were made, with their environments. */
const PROJECTS: { name: string; environments: string[] }[] = [
  { name: "Café", environments: ["Local", "Pré-prod", "Pre prod", "New"] },
  { name: "Café", environments: ["Local"] },
  { name: "Cafe 2", environments: ["Production"] },
  { name: `${"Très long nom ".repeat(7)}fin`.slice(0, 100), environments: ["Staging"] },
  { name: "Cœur", environments: ["Production"] },
  { name: "New", environments: ["Local"] },
  { name: "2026", environments: ["2026"] },
  { name: "!!!", environments: ["!!!"] },
  // No environment: nothing to deploy, no application.
  { name: "Vide", environments: [] },
];

/** The identifiers the platform gives these names one after the other: what the SQL must give. */
function expectedSlugs(names: string[], fallback: string) {
  const taken = new Set<string>();
  return names.map((name) => {
    const slug = freeSlug(slugOf(name, fallback), taken);
    taken.add(slug);
    return slug;
  });
}

describe("the migration of the environments into applications", () => {
  let db: Db;
  let client: Client;
  const query = async <Row>(text: string, values: unknown[] = []) =>
    (await client.query(text, values)).rows as Row[];
  /** What each environment held before: its id, its project, its address and its sealed key. */
  const before: { id: string; projectId: string; url: string; key: string; createdAt: Date }[] = [];
  const projectIds: string[] = [];

  beforeAll(async () => {
    db = createDb(apiEnv(process.env).DATABASE_URL);
    client = await db.$client.connect();
    await client.query("begin");
    await client.query(`create schema ${SCHEMA}`);
    await client.query(`set local search_path to ${SCHEMA}`);
    for (const statement of statements(BEFORE)) {
      await client.query(statement);
    }
    for (const [index, project] of PROJECTS.entries()) {
      const [row] = await query<{ id: string }>(
        `insert into projects (name, created_at) values ($1, now() + make_interval(secs => $2))
         returning id`,
        [project.name, index],
      );
      projectIds.push(row!.id);
      for (const [order, name] of project.environments.entries()) {
        const id = randomUUID();
        const url = `http://localhost:${3000 + before.length}`;
        // A key sealed bound to its environment, and one sealed before keys were bound.
        const key =
          before.length % 2 === 0
            ? vault.seal(KEY, { deploymentId: id, url })
            : sealedInVersion1(KEY);
        const [environment] = await query<{ created_at: Date }>(
          `insert into environments (id, project_id, name, url, admin_key, created_at)
           values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) returning created_at`,
          [id, row!.id, name, url, key, index * 10 + order],
        );
        before.push({ id, projectId: row!.id, url, key, createdAt: environment!.created_at });
      }
    }
    for (const folder of LOT) {
      for (const statement of statements(folder)) {
        await client.query(statement);
      }
    }
  });

  afterAll(async () => {
    await client?.query("rollback");
    client?.release();
    await db?.$client.end();
  });

  it("comes right after the migration it reads the rows of, in that order", () => {
    const folders = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    // The migrator applies them by name: a folder sorted elsewhere would run before its rows, one
    // between them would see them half done. Later migrations come after the three.
    const sorted = folders.toSorted();
    const at = sorted.indexOf(BEFORE);
    expect(sorted.slice(at, at + 4)).toEqual([BEFORE, ...LOT]);
  });

  it("gives every project an identifier from its name, the next ones of a name numbered", async () => {
    const rows = await query<{ id: string; slug: string }>("select id, slug from projects");
    const slugById = new Map(rows.map((row) => [row.id, row.slug]));

    expect(projectIds.map((id) => slugById.get(id))).toEqual(
      expectedSlugs(
        PROJECTS.map((project) => project.name),
        "projet",
      ),
    );
    for (const { slug } of rows) {
      expect(slug).toMatch(SLUG_PATTERN);
      expect(slug.length).toBeLessThanOrEqual(SLUG_MAX);
    }
  });

  it("gives every environment an identifier within its project", async () => {
    for (const [index, project] of PROJECTS.entries()) {
      const rows = await query<{ slug: string }>(
        "select slug from environments where project_id = $1 order by created_at, id",
        [projectIds[index]],
      );

      expect(rows.map((row) => row.slug)).toEqual(
        expectedSlugs(project.environments, "environnement"),
      );
    }
  });

  it("computes in SQL the identifier the platform computes, whatever the name", async () => {
    const names = [
      "Boutique",
      "Café",
      "  Mon   projet !  ",
      "Cœur & Æther",
      "ŒUVRE",
      "Straße",
      "ÉLISE",
      "Ñandú",
      "2026",
      "!!!",
      "",
      "日本",
      `${"a".repeat(49)} b`,
      "1".repeat(100),
      "é".repeat(100),
    ];

    for (const fallback of ["projet", "environnement"]) {
      const rows = await query<{ slug: string }>(
        "select pg_temp.slug_of(name, $1) as slug from unnest($2::text[]) with ordinality as n(name, i) order by i",
        [fallback, names],
      );

      expect(rows.map((row) => row.slug)).toEqual(names.map((name) => slugOf(name, fallback)));
    }
  });

  it("makes the API of each project that has environments, « API principale »", async () => {
    const rows = await query<{ project_id: string; slug: string; name: string; type: string }>(
      "select project_id, slug, name, type from applications",
    );

    expect(rows.toSorted((a, b) => a.project_id.localeCompare(b.project_id))).toEqual(
      projectIds
        .filter((_, index) => PROJECTS[index]!.environments.length > 0)
        .map((id) => ({ project_id: id, slug: "api", name: "API principale", type: "api" }))
        .toSorted((a, b) => a.project_id.localeCompare(b.project_id)),
    );
  });

  it("deploys it in each environment, with the id, the address and the key of the environment", async () => {
    const rows = await query<{
      id: string;
      project_id: string;
      environment_id: string;
      url: string;
      admin_key: string;
      key_set_at: Date;
      slug: string;
    }>(
      `select d.*, a.slug from deployments d join applications a on a.id = d.application_id
       order by d.created_at, d.id`,
    );

    expect(rows.map((row) => [row.id, row.environment_id, row.project_id, row.url])).toEqual(
      before.map((environment) => [
        environment.id,
        environment.id,
        environment.projectId,
        environment.url,
      ]),
    );
    expect(rows.map((row) => row.admin_key)).toEqual(before.map((environment) => environment.key));
    expect(rows.map((row) => row.key_set_at)).toEqual(
      before.map((environment) => environment.createdAt),
    );
    expect(new Set(rows.map((row) => row.slug))).toEqual(new Set(["api"]));
  });

  // A key of v1 no longer opens since keys are bound: it is given again.
  it("leaves every key as it was for its deployment: v2 opens, v1 is given again", async () => {
    const rows = await query<{ id: string; url: string; admin_key: string }>(
      "select id, url, admin_key from deployments",
    );

    expect(rows.map((row) => row.admin_key.split(".")[0])).toEqual(
      expect.arrayContaining(["v1", "v2"]),
    );
    for (const row of rows) {
      const open = () => vault.open(row.admin_key, { deploymentId: row.id, url: row.url });
      if (row.admin_key.startsWith("v2.")) {
        expect(open()).toBe(KEY);
      } else {
        expect(open).toThrow("give it again");
      }
    }
  });

  it("leaves environments without an address or a key, and identifiers required", async () => {
    const columns = await query<{ table_name: string; column_name: string; is_nullable: string }>(
      `select table_name, column_name, is_nullable from information_schema.columns
       where table_schema = $1 and table_name in ('projects', 'environments')
       order by table_name, column_name`,
      [SCHEMA],
    );

    expect(columns).toEqual([
      { table_name: "environments", column_name: "created_at", is_nullable: "NO" },
      { table_name: "environments", column_name: "id", is_nullable: "NO" },
      { table_name: "environments", column_name: "name", is_nullable: "NO" },
      { table_name: "environments", column_name: "project_id", is_nullable: "NO" },
      { table_name: "environments", column_name: "slug", is_nullable: "NO" },
      { table_name: "projects", column_name: "created_at", is_nullable: "NO" },
      { table_name: "projects", column_name: "id", is_nullable: "NO" },
      { table_name: "projects", column_name: "name", is_nullable: "NO" },
      { table_name: "projects", column_name: "slug", is_nullable: "NO" },
    ]);
  });
});
