/**
 * The history drizzle-kit keeps of the migrations, next to their SQL: each `snapshot.json` names
 * the ones it follows (`prevIds`) and holds what it changes (drizzle-kit 1.0 RC, version 9). Two
 * branches that changed the tables leave two migrations that follow the same one. drizzle-kit
 * settles that alone when they touch other things; when they touch the same one it refuses to
 * write any migration, for good, and its own way out deletes migrations that databases have
 * applied (test of 2026-12-15, L1).
 */

/** A `snapshot.json`, from the root of the repository; its text null when it was not read. */
export interface SnapshotFile {
  path: string;
  text: string | null;
}

/** A row of the schema, as drizzle-kit writes it: its kind, and what names it among its kind. */
type Row = Record<string, unknown> & { entityType: string };

type Delta =
  | { op: "create"; row: Row }
  | { op: "drop"; key: string }
  | { op: "alter" | "rename"; key: string; set: Record<string, unknown> };

interface Snapshot {
  path: string;
  /** The folder of the migration: its date, then its name. */
  name: string;
  text: string;
  raw: Record<string, unknown> & {
    type: "base" | "diff";
    id: string;
    prevIds: string[];
    ddl?: Row[];
    deltas?: Delta[];
  };
}

/** The snapshots are not those this code knows: another version, a file missing or changed. */
export class UnknownHistory extends Error {
  constructor(readonly path: string) {
    super(`The history of the migrations cannot be read at ${path}`);
  }
}

/** What the first migration follows. */
const ORIGIN = "00000000-0000-0000-0000-000000000000";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRow = (value: unknown): value is Row =>
  isObject(value) && typeof value.entityType === "string";

function isDelta(value: unknown): value is Delta {
  if (!isObject(value)) return false;
  if (value.op === "create") return isRow(value.row);
  if (typeof value.key !== "string" || !value.key.includes("\0")) return false;
  return (
    value.op === "drop" || ((value.op === "alter" || value.op === "rename") && isObject(value.set))
  );
}

const listOf = <T>(value: unknown, is: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.every(is);

const isString = (value: unknown): value is string => typeof value === "string";

function snapshotOf({ path, text }: SnapshotFile): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? "");
  } catch {
    throw new UnknownHistory(path);
  }
  const known =
    isObject(raw) &&
    raw.version === "9" &&
    raw.dialect === "postgres" &&
    isString(raw.id) &&
    listOf(raw.prevIds, isString) &&
    (raw.type === "base"
      ? listOf(raw.ddl, isRow)
      : raw.type === "diff" && listOf(raw.deltas, isDelta));
  if (!known) throw new UnknownHistory(path);
  return { path, name: path.split("/").at(-2) ?? path, text: text!, raw: raw as Snapshot["raw"] };
}

/** In the order a new database applies them, each following ones that are there. */
function historyOf(files: SnapshotFile[]): Snapshot[] {
  const snapshots = files
    .map(snapshotOf)
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const ids = new Set([ORIGIN]);
  for (const snapshot of snapshots) {
    // One missing, one that follows a later one: what it changes is not known then.
    if (ids.has(snapshot.raw.id) || !snapshot.raw.prevIds.every((id) => ids.has(id))) {
      throw new UnknownHistory(snapshot.path);
    }
    ids.add(snapshot.raw.id);
  }
  return snapshots;
}

/** As drizzle-kit writes it; the line a formatter of the project may end it with is kept. */
const textOf = ({ text }: Snapshot, raw: Snapshot["raw"]) =>
  `${JSON.stringify(raw, null, 2)}${text.endsWith("\n") ? "\n" : ""}`;

/** The snapshots rewritten, those that stay as they are left out. */
const changesOf = (written: { snapshot: Snapshot; raw: Snapshot["raw"] }[]) =>
  written
    .filter(({ snapshot, raw }) => JSON.stringify(snapshot.raw) !== JSON.stringify(raw))
    .map(({ snapshot, raw }) => ({ path: snapshot.path, content: textOf(snapshot, raw) }));

/** What names a row among those of its kind, as drizzle-kit tells two apart. */
function keyOf(row: Row) {
  const names =
    row.entityType === "schemas" || row.entityType === "roles"
      ? [row.name]
      : row.entityType === "privileges"
        ? [row.schema, row.table, row.grantor, row.grantee, row.type]
        : ["tables", "enums", "indexes", "sequences", "views"].includes(row.entityType)
          ? [row.schema, row.name]
          : [row.schema, row.table, row.name];
  return `${row.entityType}\0${JSON.stringify(names)}`;
}

/** The schema a history leaves, enough of it to tell whether a thing is there already. */
class Schema {
  private rows = new Map<string, Row>();

  has(row: Row) {
    return this.rows.has(keyOf(row));
  }

  add(row: Row) {
    this.rows.set(keyOf(row), row);
  }

  apply(delta: Delta) {
    if (delta.op === "create") {
      if (!this.has(delta.row)) this.add(delta.row);
      return;
    }
    const row = this.rows.get(delta.key);
    if (row === undefined) return;
    this.rows.delete(delta.key);
    if (delta.op !== "drop") this.add({ ...row, ...delta.set, entityType: row.entityType });
    if (row.entityType !== "tables" && row.entityType !== "schemas") return;
    // What a table or a schema holds goes with it, or follows its new name.
    const { name } = delta.op === "drop" ? {} : delta.set;
    if (delta.op !== "drop" && name === undefined) return;
    const within = Array.from(this.rows.values()).filter((held) =>
      row.entityType === "schemas"
        ? held.schema === row.name
        : held.schema === row.schema && held.table === row.name,
    );
    for (const held of within) {
      this.rows.delete(keyOf(held));
      if (name !== undefined) {
        this.add({ ...held, [row.entityType === "schemas" ? "schema" : "table"]: name });
      }
    }
  }
}

/**
 * The snapshots to rewrite once the migrations of these names are gone: what followed one of them
 * follows what it followed. For migrations no database has applied (test of 2026-12-15, L6): one
 * that stays changes nothing of what those that go made.
 */
export function without(
  files: SnapshotFile[],
  names: ReadonlySet<string>,
): { path: string; content: string }[] {
  const snapshots = historyOf(files);
  const gone = new Map(
    snapshots
      .filter((snapshot) => names.has(snapshot.name))
      .map((snapshot) => [snapshot.raw.id, snapshot.raw.prevIds]),
  );
  const standing = (ids: string[]): string[] =>
    ids.flatMap((id) => {
      const before = gone.get(id);
      return before === undefined ? [id] : standing(before);
    });
  return changesOf(
    snapshots
      .filter((snapshot) => !names.has(snapshot.name))
      .map((snapshot) => {
        const prevIds = [...new Set(standing(snapshot.raw.prevIds))];
        // The first one gone, and not this one: nothing tells what it changes any more.
        if (snapshot.raw.type === "diff" && prevIds[0] === ORIGIN) {
          throw new UnknownHistory(snapshot.path);
        }
        return { snapshot, raw: { ...snapshot.raw, prevIds } };
      }),
  );
}

/** What a migration follows, near and far, itself included. */
function ancestorsOf(id: string, byId: Map<string, Snapshot>) {
  const found = new Set<string>();
  const left = [id];
  while (left.length > 0) {
    const next = left.pop()!;
    if (found.has(next) || !byId.has(next)) continue;
    found.add(next);
    left.push(...byId.get(next)!.raw.prevIds);
  }
  return found;
}

/**
 * The snapshots to rewrite so that the migrations follow one another, in the order of their names,
 * which is the one a new database applies them in: from the first that a branch alone had. Their
 * SQL stays as it is, and so does what each changes, but for a thing made twice: the first one
 * made it, as `ADD COLUMN IF NOT EXISTS` has it, and drizzle-kit takes no other with its name. If
 * the second made it otherwise, the next migration brings it to what the tables say. None to
 * rewrite when no two branches are left open.
 */
export function chained(files: SnapshotFile[]): { path: string; content: string }[] {
  const snapshots = historyOf(files);
  const byId = new Map(snapshots.map((snapshot) => [snapshot.raw.id, snapshot]));
  const followed = new Set(snapshots.flatMap((snapshot) => snapshot.raw.prevIds));
  const last = snapshots.filter((snapshot) => !followed.has(snapshot.raw.id));
  if (last.length < 2) return [];
  const histories = last.map((snapshot) => ancestorsOf(snapshot.raw.id, byId));
  const from = snapshots.findIndex(
    (snapshot) => !histories.every((history) => history.has(snapshot.raw.id)),
  );
  const schema = new Schema();
  return changesOf(
    snapshots.map((snapshot, index) => {
      const { raw } = snapshot;
      const before = snapshots[index - 1];
      // Two first migrations: not two branches, two projects.
      if (raw.type === "base") {
        if (index > 0) throw new UnknownHistory(snapshot.path);
        for (const row of raw.ddl ?? []) schema.add(row);
        return { snapshot, raw };
      }
      const deltas = (raw.deltas ?? []).filter((delta) => {
        const again = index >= from && delta.op === "create" && schema.has(delta.row);
        schema.apply(delta);
        return !again;
      });
      if (index < from || before === undefined) return { snapshot, raw };
      return { snapshot, raw: { ...raw, prevIds: [before.raw.id], deltas } };
    }),
  );
}
