import {
  type IndexedTable,
  kindOfPath,
  readFile,
  type TableChange,
  type ColumnRename,
  snakeCased,
  tableChanges,
  underNewNames,
  type TypeLoss,
} from "@repo/element-index";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { Trans, useTranslation } from "react-i18next";

import {
  getListEnvironmentRowsQueryOptions,
  useReadEnvironmentTables,
} from "#src/api/generated/api";
import type { AdminTablesTablesItem, Project } from "#src/api/generated/api.schemas";
import { listOf } from "#src/lib/format";
import { retryUnlessEnvironment } from "#src/lib/runs";

// What a commit does to the rows already there (gardening test of 2026-12-15, L5), said before it
// is made: the deploy of Dev that follows applies its migration at once, and the values of a column
// dropped are gone by the time the badge of the migration says it.

/** A change of a table, and how many rows of Dev it is about; undefined when that is not known. */
export type DataChange = TableChange & { rows?: number };

/** The text of a file before and after the drafts of a commit. */
export interface TextChange {
  path: string;
  before: string;
  after: string;
  /** The columns the tool renamed in it: their values are kept (test of 2026-12-15, L4). */
  renames: ColumnRename[];
}

/** The filter that keeps the rows a change is about; none for all those of its table. */
function filterOf(change: TableChange, column: string) {
  switch (change.kind) {
    case "drop_column":
    case "type_change": {
      return [{ column, op: "notNull" }];
    }
    case "set_not_null": {
      return [{ column, op: "null" }];
    }
    case "drop_value": {
      return [{ column, op: "eq", value: change.value }];
    }
    default: {
      return [];
    }
  }
}

/**
 * The rows of Dev a change is about, as a request of one row that gives their total; `none` when
 * Dev has no such table; undefined when its code names the column another way than Dev does.
 */
function countOf(change: TableChange, tables: readonly AdminTablesTablesItem[]) {
  const table = tables.find(({ name }) => name === change.table);
  if (!table) return "none";
  // A column added is not in Dev: its rows are those of the table.
  if (change.column === undefined || change.kind === "not_null_without_default") {
    return { table: table.name, filter: [] };
  }
  const names = [change.column, snakeCased(change.column)];
  const column = table.columns.find(({ name }) => names.includes(name))?.name;
  return column === undefined ? undefined : { table: table.name, filter: filterOf(change, column) };
}

/** Whether it takes a table or a column out, with what its rows hold. */
const takesOut = ({ kind }: TableChange) => kind === "drop_table" || kind === "drop_column";

/**
 * Whether the commit loses them, or a part of each: rounded or cut to the new type of their column
 * (test of 2026-12-16, N2). For what may be a rename, the tool asks before it writes.
 */
export const loses = (change: DataChange) =>
  ((takesOut(change) && change.arrives === undefined) || change.loss !== undefined) &&
  change.rows !== 0;

/** What to agree to before a commit that loses them: erased, changed for good, or both. */
export function agreementTo(lost: readonly DataChange[]) {
  const altered = lost.some((change) => change.loss !== undefined);
  if (!altered) return "commit.data.agree" as const;
  return lost.some(takesOut)
    ? ("commit.data.agreeBoth" as const)
    : ("commit.data.agreeAltered" as const);
}

/**
 * What the files of a commit do to the rows there, with those of Dev counted when the commit
 * deploys it (`dev`). A change Dev has no row for is said only if it takes something out: another
 * environment may have some, which the page of its merge says.
 */
export function useDataChanges(
  projectId: string,
  dev: Project["environments"][number] | undefined,
  texts: readonly TextChange[],
  enabled: boolean,
): DataChange[] {
  const files = texts.filter(({ path }) => kindOfPath(path) === "table");
  // Read again when a text changes, not at each letter of the message.
  const key = JSON.stringify(files);
  const changes = useMemo(() => {
    const tablesOf = (state: "before" | "after") =>
      (JSON.parse(key) as TextChange[]).flatMap((file) =>
        readFile(file.path, file[state]).elements.filter(
          (element): element is IndexedTable => element.kind === "table",
        ),
      );
    const renames = (JSON.parse(key) as TextChange[]).flatMap((file) => file.renames);
    const after = tablesOf("after");
    return tableChanges(underNewNames(tablesOf("before"), after, renames), after);
  }, [key]);

  const counted = enabled && dev !== undefined && changes.length > 0;
  const tables = useReadEnvironmentTables(projectId, dev?.id ?? "", {
    query: { enabled: counted, retry: retryUnlessEnvironment, staleTime: 30_000 },
  });
  const asked = changes.map((change) => tables.data && countOf(change, tables.data.tables));
  const counts = useQueries({
    queries: asked.map((count) => ({
      ...getListEnvironmentRowsQueryOptions(
        projectId,
        dev?.id ?? "",
        typeof count === "object" ? count.table : "",
        {
          limit: 1,
          ...(typeof count === "object" &&
            count.filter.length > 0 && { filter: JSON.stringify(count.filter) }),
        },
        { query: { retry: retryUnlessEnvironment, staleTime: 10_000 } },
      ),
      enabled: counted && typeof count === "object",
    })),
  });
  const reading = counted && tables.isPending;
  return changes.flatMap((change, index): DataChange[] => {
    const count = asked[index];
    const rows = count === "none" ? 0 : counts[index]?.data?.total;
    if (rows !== undefined) {
      // Two rows at least share a value.
      const least = change.kind === "add_unique" ? 2 : 1;
      return rows < least && !takesOut(change) ? [] : [{ ...change, rows }];
    }
    // Not said until Dev answers, unless something goes: it would come and go.
    const waits = reading || (typeof count === "object" && counts[index]?.isPending);
    return waits && !takesOut(change) ? [] : [change];
  });
}

/** The key of the sentence of each change: « commit.data.dropColumn ». */
const SAID = {
  drop_table: "dropTable",
  drop_column: "dropColumn",
  drop_value: "dropValue",
  set_not_null: "setNotNull",
  not_null_without_default: "notNullWithoutDefault",
  type_change: "typeChange",
  add_unique: "addUnique",
  add_check: "addCheck",
} as const satisfies Record<TableChange["kind"], string>;

/** What the new type of a column takes from its values, and whether one may stop the migration. */
function SaidLoss({ change, loss }: { change: DataChange; loss: TypeLoss }) {
  const { t } = useTranslation("editor");
  const { rows } = change;
  const values = { name: `${change.table}.${change.column}`, size: loss.size };
  const components = { code: <code className="font-mono" /> };
  return (
    <>
      {rows === undefined ? (
        <Trans
          t={t}
          i18nKey={`commit.data.typeLoss.${loss.to}.said`}
          values={values}
          components={components}
        />
      ) : (
        <Trans
          t={t}
          i18nKey={`commit.data.typeLoss.${loss.to}.counted`}
          count={rows}
          values={values}
          components={components}
        />
      )}
      {loss.fails && ` ${t("commit.data.typeLoss.fails")}`}
    </>
  );
}

/** One change, in a sentence. */
function Said({ change }: { change: DataChange }) {
  const { t } = useTranslation("editor");
  const { kind, rows, arrives, loss } = change;
  const values = {
    name: change.column === undefined ? change.table : `${change.table}.${change.column}`,
    value: change.value,
    others: listOf(arrives ?? []),
  };
  const components = { code: <code className="font-mono" /> };
  if (loss) return <SaidLoss change={change} loss={loss} />;
  if (kind === "drop_table" || kind === "drop_column") {
    const said = SAID[kind];
    if (arrives) {
      return (
        <Trans
          t={t}
          i18nKey={`commit.data.${said}.renamed`}
          values={values}
          components={components}
        />
      );
    }
    if (rows === 0) {
      return (
        <Trans t={t} i18nKey={`commit.data.${said}.none`} values={values} components={components} />
      );
    }
  }
  // A value two rows share, a rule one breaks: the rows there are counted, not those.
  if (rows === undefined || kind === "add_unique" || kind === "add_check") {
    return (
      <Trans
        t={t}
        i18nKey={`commit.data.${SAID[kind]}.said`}
        values={values}
        components={components}
      />
    );
  }
  return (
    <Trans
      t={t}
      i18nKey={`commit.data.${SAID[kind]}.counted`}
      count={rows}
      values={values}
      components={components}
    />
  );
}

/** What the commit does to the rows there, one change a line. */
export function DataChanges({ changes, inDev }: { changes: DataChange[]; inDev: boolean }) {
  const { t } = useTranslation("editor");
  const title = t(inDev ? "commit.data.inDev" : "commit.data.later");
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm">
      <p className="font-medium">{title}</p>
      <ul aria-label={title} className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {changes.map((change) => (
          <li key={JSON.stringify([change.kind, change.table, change.column, change.value])}>
            <Said change={change} />
          </li>
        ))}
      </ul>
    </div>
  );
}
