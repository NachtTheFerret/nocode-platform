import type {
  DbOperation,
  IndexedElement,
  IndexedTable,
  IndexedWorkflow,
  Location,
  Problem,
} from "./types";
import { walkOutline } from "./workflow";

/** A column a step of an old version of a workflow reads or writes, in its table. */
export interface OldVersionUse {
  slug: string;
  version: number;
  path: string;
  /** The query that names it. */
  at: Location;
  /** Its table, by its name in the database. */
  table: string;
  column: string;
}

/** The columns a query names: in its conditions, its values, the columns it keeps or adds up. */
export function columnsOf(database: DbOperation): string[] {
  const named = new Set<string>();
  const where = database.where;
  if (where && "conditions" in where) {
    for (const condition of where.conditions) {
      if ("column" in condition) named.add(condition.column);
      else for (const inner of condition.conditions) named.add(inner.column);
    }
  }
  if (database.values && "fields" in database.values) {
    for (const field of database.values.fields) named.add(field.name);
  }
  if (Array.isArray(database.kept)) for (const column of database.kept) named.add(column);
  if (Array.isArray(database.returned)) for (const column of database.returned) named.add(column);
  if (database.summed !== undefined) named.add(database.summed);
  return [...named];
}

/**
 * The workflows of the project that are an old version of another: a version below the newest
 * of their slug, which the runs that started on it still use (ADR 0022).
 */
function oldVersions(elements: readonly IndexedElement[]) {
  const workflows = elements.filter(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );
  const newest = new Map<string, number>();
  for (const workflow of workflows) {
    if (workflow.slug === undefined) continue;
    newest.set(workflow.slug, Math.max(newest.get(workflow.slug) ?? 0, workflow.version));
  }
  return workflows.filter(
    (workflow): workflow is IndexedWorkflow & { slug: string } =>
      workflow.slug !== undefined && workflow.version < newest.get(workflow.slug)!,
  );
}

/**
 * The columns the queries of the old versions of the workflows read or write, those of their
 * steps the reader knows: a query written as code says none.
 */
export function oldVersionUses(elements: readonly IndexedElement[]): OldVersionUse[] {
  const uses: OldVersionUse[] = [];
  for (const workflow of oldVersions(elements)) {
    const add = (database: DbOperation) => {
      if (database.tableName === undefined) return;
      for (const column of columnsOf(database)) {
        uses.push({
          slug: workflow.slug,
          version: workflow.version,
          path: workflow.path,
          at: database.at,
          table: database.tableName,
          column,
        });
      }
    };
    walkOutline(workflow.outline, (node) => {
      if (node.kind !== "step") return;
      if (node.database) add(node.database);
      for (const action of node.actions ?? []) {
        if (action.kind === "database") add(action.database);
      }
    });
  }
  return uses;
}

/** The old versions whose queries name `column` of `table`, each once. */
export function oldVersionsUsing(
  elements: readonly IndexedElement[],
  table: string,
  column: string,
): { slug: string; version: number; path: string }[] {
  const found = new Map<string, { slug: string; version: number; path: string }>();
  for (const use of oldVersionUses(elements)) {
    if (use.table === table && use.column === column) {
      found.set(use.path, { slug: use.slug, version: use.version, path: use.path });
    }
  }
  return [...found.values()];
}

/** « la version 1 de ship-order », or several of them, as a sentence says them. */
export function versionsSaid(versions: readonly { slug: string; version: number }[]) {
  const said = versions.map(({ slug, version }) => `la version ${version} de ${slug}`);
  return said.length <= 1 ? (said[0] ?? "") : `${said.slice(0, -1).join(", ")} et ${said.at(-1)}`;
}

/**
 * A column an old version of a workflow reads or writes that its table no longer has (step 9 of
 * the conception): the runs still on that version would fail at that step. An error, as a
 * breaking change without a new version is: the column comes back, or the version is retired
 * once no run uses it.
 */
export function columnsGoneForOldVersions(elements: readonly IndexedElement[]): Problem[] {
  const tables = new Map<string, IndexedTable>();
  for (const element of elements) {
    if (element.kind === "table" && element.name !== undefined) tables.set(element.name, element);
  }
  const problems: Problem[] = [];
  const said = new Set<string>();
  for (const use of oldVersionUses(elements)) {
    const table = tables.get(use.table);
    // A table gone is said by the index already, for every workflow that names it.
    if (!table || table.columns.some((column) => column.name === use.column)) continue;
    const key = JSON.stringify([use.path, use.table, use.column]);
    if (said.has(key)) continue;
    said.add(key);
    problems.push({
      severity: "error",
      code: "column-gone-for-old-version",
      message: `La colonne ${use.column} de ${use.table} n'existe plus, et la version ${use.version} de ${use.slug} l'utilise encore : ses runs pas finis échoueraient à cette étape. Remettez la colonne, ou retirez la version ${use.version} quand plus aucun run ne l'utilise.`,
      path: use.path,
      at: use.at,
    });
  }
  return problems;
}
