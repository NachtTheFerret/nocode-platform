import { Popover } from "@base-ui/react/popover";
import { keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper, useTable } from "@tanstack/react-table";
import {
  Braces,
  ChevronLeft,
  ChevronRight,
  Filter,
  ListPlus,
  Lock,
  PanelRight,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, Fragment, useCallback, useId, useMemo, useRef, useState } from "react";

import {
  getListEnvironmentRowsQueryKey,
  useDeleteEnvironmentRows,
  useInsertEnvironmentRow,
  useInsertEnvironmentRows,
  useListEnvironmentRows,
  useUpdateEnvironmentRow,
} from "#src/api/generated/api";
import type {
  AdminRowsRowsItem,
  AdminTablesTablesItem,
  AdminTablesTablesItemColumnsItem,
} from "#src/api/generated/api.schemas";
import { BulkRowsDialog } from "#src/components/database/bulk-rows-dialog";
import {
  booleanOf,
  browserZone,
  type ClockKind,
  fieldOf,
  kindOf,
  typedOf,
} from "#src/components/database/column-kinds";
import { ColumnMenu } from "#src/components/database/column-menu";
import { DeleteRowsDialog } from "#src/components/database/delete-rows-dialog";
import { type Pointing, usePointingRows } from "#src/components/database/pointing-rows";
import { usePointedLabels } from "#src/components/database/relation-field";
import { type Relation, relationOf } from "#src/components/database/relations";
import {
  keyOf,
  keySaid,
  keyText,
  RowPanel,
  type RowOpened,
  type RowSide,
} from "#src/components/database/row-panel";
import { LoadError, StaleNotice } from "#src/components/load-state";
import { ColumnsPanel } from "#src/components/table/columns-panel";
import { ResizeHandle } from "#src/components/table/resize-handle";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { ariaSort, SortButton } from "#src/components/ui/sort-header";
import { Switch } from "#src/components/ui/switch";
import { textLink } from "#src/components/ui/text-link";
import { answerLost, writeFailure } from "#src/lib/data-writes";
import { countOf } from "#src/lib/format";
import { type EnvironmentPlace, projectEditorLink } from "#src/lib/links";
import { failureOf, retryUnlessEnvironment } from "#src/lib/runs";
import {
  clampWidth,
  columnMove,
  layoutFeatures,
  MAX_WIDTH,
  MIN_WIDTH,
  useColumnLayout,
} from "#src/lib/table-layout";
import { cn } from "#src/lib/utils";

/** The rows of a page: as many as the admin API gives unasked. */
export const PAGE_ROWS = 50;

export const FILTER_OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "null",
  "notNull",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface DataFilter {
  column: string;
  op: FilterOp;
  value?: string | undefined;
}

/** What the address of the page keeps of the tab Données. */
export interface DataSearch {
  table?: string | undefined;
  page?: number | undefined;
  sort?: string | undefined;
  order?: "asc" | "desc" | undefined;
  filters?: DataFilter[] | undefined;
}

const OP_SAID: Record<FilterOp, string> = {
  eq: "est égal à",
  ne: "est différent de",
  lt: "est inférieur à",
  lte: "est inférieur ou égal à",
  gt: "est supérieur à",
  gte: "est supérieur ou égal à",
  contains: "contient",
  null: "est vide",
  notNull: "n'est pas vide",
};

/** The operators that compare with no value. */
const NO_VALUE = new Set<FilterOp>(["null", "notNull"]);

/** What the browser's field of a date, a date and time or a time is. */
const CLOCK_INPUT: Record<ClockKind, string> = {
  date: "date",
  instant: "datetime-local",
  timestamp: "datetime-local",
  time: "time",
};

/**
 * How the value of a filter is entered, as the form of a row enters its column: a list of its
 * values, a switch, the browser's field of a date or a time. « contient » searches the text of
 * any column: its value is text.
 */
function filterKind(column: AdminTablesTablesItemColumnsItem | undefined, op: FilterOp) {
  if (column === undefined || op === "contains") return { kind: "text" as const, choices: [] };
  return { kind: kindOf(column.type), choices: column.values ?? [] };
}

/** The value a filter starts with: « Non » for a boolean, which its switch shows; else nothing. */
function startOf(column: AdminTablesTablesItemColumnsItem | undefined, op: FilterOp) {
  return filterKind(column, op).kind === "boolean" ? "false" : "";
}

/** The value of a filter said in its line: a boolean in words, a moment at this browser's hour. */
function valueSaid(column: AdminTablesTablesItemColumnsItem | undefined, filter: DataFilter) {
  const value = filter.value ?? "";
  const { kind, choices } = filterKind(column, filter.op);
  if (choices.length > 0) return value;
  if (kind === "boolean") {
    const yes = booleanOf(value);
    return yes === undefined ? value : yes ? "Oui" : "Non";
  }
  if (kind === "instant") return fieldOf("instant", value)?.replace("T", " ") ?? value;
  return value;
}

/**
 * The field of the value of a filter, by the kind of its column. Whether what it holds may be
 * added: a list or a field of the browser wants a value, a text may be empty.
 */
function FilterValue({
  column,
  op,
  value,
  onChange,
}: {
  column: AdminTablesTablesItemColumnsItem | undefined;
  op: FilterOp;
  value: string;
  onChange: (value: string) => void;
}) {
  const zone = useId();
  const { kind, choices } = filterKind(column, op);
  if (choices.length > 0) {
    return (
      <Select
        aria-label="Valeur"
        value={choices.includes(value) ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono"
      >
        <option value="" disabled>
          Choisir une valeur
        </option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </Select>
    );
  }
  if (kind === "boolean") {
    const yes = value === "true";
    return (
      <div className="flex items-center gap-2 text-sm">
        <Switch
          aria-label="Valeur"
          checked={yes}
          onCheckedChange={(checked) => onChange(String(checked))}
        />
        <span>{yes ? "Oui" : "Non"}</span>
      </div>
    );
  }
  if (kind === "text") {
    return (
      <Input
        aria-label="Valeur"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono"
      />
    );
  }
  return (
    <>
      <Input
        aria-label="Valeur"
        aria-describedby={kind === "instant" ? zone : undefined}
        type={CLOCK_INPUT[kind]}
        step={kind === "date" ? undefined : 1}
        value={fieldOf(kind, value) ?? ""}
        onChange={(event) => {
          const typed = event.target.value;
          onChange(typed === "" ? "" : typedOf(kind, typed));
        }}
        className="font-mono"
      />
      {kind === "instant" && (
        <p id={zone} className="text-xs text-muted-foreground">
          À l'heure de {browserZone()}
        </p>
      )}
    </>
  );
}

/** Whether a filter may be added with its value: a list or a field of the browser wants one. */
function filterReady(
  column: AdminTablesTablesItemColumnsItem | undefined,
  op: FilterOp,
  value: string,
) {
  if (NO_VALUE.has(op)) return true;
  const { kind, choices } = filterKind(column, op);
  if (choices.length > 0) return choices.includes(value);
  return kind === "text" || kind === "boolean" || value !== "";
}

const TIME = /^(timestamp|date|time)/;

/** The width a column starts at, by what its type writes. */
function typeWidth(type: string) {
  if (type === "uuid") return 300;
  if (TIME.test(type)) return 220;
  if (/^(integer|smallint|bigint|real|double|numeric|boolean)/.test(type)) return 110;
  if (/^jsonb?$/.test(type)) return 260;
  return 180;
}

/**
 * The width a column starts at: what its type writes, and at least its name on one line beside
 * the button of its menu (`taux_horaire` was cut at 110 px, gardening test of 2026-12-13). A
 * character of the monospace font of 12 px is 7.2 px wide; the padding, the gap and the button
 * take 64.
 */
function widthOf(column: AdminTablesTablesItemColumnsItem) {
  return Math.min(
    MAX_WIDTH,
    Math.max(typeWidth(column.type), Math.ceil(column.name.length * 7.3) + 64),
  );
}

/** A name of the code that breaks after its underscores, where it reads in words. */
function breakable(name: string) {
  return name.split(/(?<=_)/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** A value of a row as a cell writes it; null for a value the table does not have. */
export function cellText(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value as number | boolean);
}

/** The way a column is sorted, said under its name: a date, recent first; else up or down. */
function orderSaid(type: string, order: "asc" | "desc") {
  if (TIME.test(type)) return order === "desc" ? "récent d'abord" : "ancien d'abord";
  return order === "desc" ? "décroissant" : "croissant";
}

/** What a column is, under its name: its type, its key. */
function columnSaid(table: AdminTablesTablesItem, column: AdminTablesTablesItemColumnsItem) {
  const key = table.foreignKeys.find((item) => item.columns.includes(column.name));
  const parts = [column.type];
  if (table.primaryKey.includes(column.name)) parts.push("clé primaire");
  if (key) {
    const index = key.columns.indexOf(column.name);
    parts.push(`→ ${key.table}.${key.foreignColumns[index]}`);
  }
  return parts.join(" · ");
}

const helper = createColumnHelper<typeof layoutFeatures, AdminRowsRowsItem>();

const numbers = new Intl.NumberFormat("fr-FR");

/** A filter asked from the menu of a column: on it, from the button that opened the menu. */
export interface FilterAsked {
  column: string;
  from: HTMLElement;
}

/**
 * The filters of the rows, kept all: each said, removed by its cross; another added below. Opened
 * by its button, or from the menu of a column, beside it: the new filter on that column, its value
 * to type.
 */
function FiltersPanel({
  table,
  filters,
  onChange,
  open,
  onOpenChange,
  asked,
}: {
  table: AdminTablesTablesItem;
  filters: readonly DataFilter[];
  onChange: (filters: DataFilter[]) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asked: FilterAsked | undefined;
}) {
  const columnOf = (name: string) => table.columns.find((item) => item.name === name);
  const [column, setColumn] = useState(table.columns[0]?.name ?? "");
  const [op, setOp] = useState<FilterOp>("eq");
  const [value, setValue] = useState(() => startOf(table.columns[0], "eq"));
  const valueBox = useRef<HTMLDivElement>(null);
  const [wasAsked, setWasAsked] = useState(asked);
  if (asked !== wasAsked) {
    setWasAsked(asked);
    if (asked) {
      setColumn(asked.column);
      setOp("eq");
      setValue(startOf(columnOf(asked.column), "eq"));
    }
  }
  const chosen = columnOf(column);
  const ready = filterReady(chosen, op, value);
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    onChange([...filters, { column, op, ...(!NO_VALUE.has(op) && { value }) }]);
    setValue(startOf(chosen, op));
  };
  // Another column, or an operator that enters its value another way: it starts again.
  const choose = (nextColumn: string, nextOp: FilterOp) => {
    const before = filterKind(chosen, op);
    const after = filterKind(columnOf(nextColumn), nextOp);
    if (
      nextColumn !== column ||
      before.kind !== after.kind ||
      before.choices.length !== after.choices.length
    ) {
      setValue(startOf(columnOf(nextColumn), nextOp));
    }
    setColumn(nextColumn);
    setOp(nextOp);
  };
  return (
    <PopoverRoot open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        render={
          <Button variant="outline" size="sm">
            <Filter aria-hidden />
            Filtrer
            {filters.length > 0 && (
              <span className="rounded bg-primary/12 px-1.5 font-mono text-xs text-primary">
                {filters.length}
              </span>
            )}
          </Button>
        }
      />
      <PopoverPopup
        anchor={asked?.from}
        initialFocus={
          asked
            ? () => valueBox.current?.querySelector<HTMLElement>("[aria-label='Valeur']") ?? true
            : undefined
        }
        // Back to the menu of the column, while it is still there.
        finalFocus={asked ? () => (asked.from.isConnected ? asked.from : true) : undefined}
        className="flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        <Popover.Title className="text-sm font-semibold">Filtres de {table.name}</Popover.Title>
        {filters.length === 0 ? (
          <p className="text-sm text-muted-foreground">Toutes les lignes, sans filtre.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {filters.map((filter, index) => {
              const said = `${filter.column} ${OP_SAID[filter.op]}${NO_VALUE.has(filter.op) ? "" : ` ${valueSaid(columnOf(filter.column), filter)}`}`;
              return (
                // Two filters may be the same: their place tells them apart.
                <li key={`${index}:${said}`} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={said}>
                    {said}
                  </span>
                  <IconButton
                    size="icon-sm"
                    label={`Retirer le filtre ${said}`}
                    onClick={() => onChange(filters.filter((_, other) => other !== index))}
                  >
                    <X aria-hidden />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        )}
        <form onSubmit={add} className="flex flex-col gap-2 border-t pt-3">
          <div className="grid grid-cols-2 gap-2">
            <Select
              aria-label="Colonne"
              value={column}
              onChange={(event) => choose(event.target.value, op)}
            >
              {table.columns.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Comparaison"
              value={op}
              onChange={(event) => choose(column, event.target.value as FilterOp)}
            >
              {FILTER_OPS.map((item) => (
                <option key={item} value={item}>
                  {OP_SAID[item]}
                </option>
              ))}
            </Select>
          </div>
          {!NO_VALUE.has(op) && (
            <div ref={valueBox} className="flex flex-col gap-1">
              <FilterValue column={chosen} op={op} value={value} onChange={setValue} />
            </div>
          )}
          <div className="flex justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={filters.length === 0}
              onClick={() => onChange([])}
            >
              Tout retirer
            </Button>
            <Button type="submit" size="sm" disabled={column === "" || !ready}>
              <Plus aria-hidden />
              Ajouter le filtre
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </PopoverRoot>
  );
}

/** The box of a checkbox of the rows, which its label makes a target. */
const box =
  "flex size-[max(1.5rem,24px)] shrink-0 cursor-pointer items-center justify-center pointer-coarse:size-11";

/** Why the rows of a table are read only here, if they are: the first reason that holds. */
function readOnlyWhy({
  table,
  writes,
  isProtected,
}: {
  table: AdminTablesTablesItem;
  writes: boolean;
  isProtected: boolean;
}) {
  if (isProtected) {
    return "Lecture seule : environnement protégé. Les données se modifient en Local et dans les environnements non protégés.";
  }
  if (!writes) {
    return "Lecture seule : l'API de ce projet n'écrit pas ses données ici. En production, ADMIN_DATA_WRITES=on les ouvre.";
  }
  if (table.primaryKey.length === 0) {
    return `Lecture seule : la table ${table.name} n'a pas de clé primaire, qui nommerait ses lignes.`;
  }
  return undefined;
}

/**
 * The rows of a table of the code, a page at a time, as the admin API of the environment reads
 * them: sorted by a column then by the key, kept by filters, in columns each viewer arranges.
 * Where the data is written (not protected, its API writes, the table has a key), a row is added,
 * changed in its panel, and rows chosen are deleted.
 */
export function DataView({
  ids,
  revision,
  project,
  branch,
  environment,
  tables,
  writes,
  isProtected,
  search,
  onSearch,
}: {
  ids: EnvironmentPlace;
  /** The revision of the admin API that reads the data. */
  revision: number;
  /** The slug of the project, whose editor a column opens in. */
  project: string;
  /** The branch the environment follows; its default branch when it follows none. */
  branch: string | undefined;
  /** The name of the environment, whose base a deletion says. */
  environment: string;
  tables: readonly AdminTablesTablesItem[];
  /** Whether the API of the project writes its data here (ADMIN_DATA_WRITES, or development). */
  writes: boolean;
  isProtected: boolean;
  search: DataSearch;
  onSearch: (search: DataSearch) => void;
}) {
  const table = tables.find((item) => item.name === search.table) ?? tables[0];
  if (!table) {
    return <p className="text-sm text-muted-foreground">Le code ne déclare aucune table.</p>;
  }
  return (
    // Another table, another grid: its layout, its filters typed, nothing chosen.
    <TableRows
      key={table.name}
      ids={ids}
      revision={revision}
      editor={(column) =>
        projectEditorLink(project, { branch, table: table.name, tableColumn: column })
      }
      environment={environment}
      tables={tables}
      table={table}
      readOnly={readOnlyWhy({ table, writes, isProtected })}
      search={search}
      onSearch={onSearch}
    />
  );
}

function TableRows({
  ids,
  revision,
  editor,
  environment,
  tables,
  table,
  readOnly,
  search,
  onSearch,
}: {
  ids: EnvironmentPlace;
  revision: number;
  /** A column of the table in the editor. */
  editor: (column: string) => ReturnType<typeof projectEditorLink>;
  environment: string;
  tables: readonly AdminTablesTablesItem[];
  table: AdminTablesTablesItem;
  /** Why its rows are read only here; none where they are written. */
  readOnly: string | undefined;
  search: DataSearch;
  onSearch: (search: DataSearch) => void;
}) {
  const writable = readOnly === undefined;
  const names = table.columns.map((column) => column.name);
  // What the address asks of another table, or of a column gone, is not asked.
  const sort = search.sort !== undefined && names.includes(search.sort) ? search.sort : undefined;
  const order = search.order ?? "asc";
  const filters = (search.filters ?? []).filter((filter) => names.includes(filter.column));
  const page = search.page ?? 1;
  const rows = useListEnvironmentRows(
    ids.projectId,
    ids.environmentId,
    table.name,
    {
      limit: PAGE_ROWS,
      offset: (page - 1) * PAGE_ROWS,
      ...(sort !== undefined && { sort, order }),
      ...(filters.length > 0 && { filter: JSON.stringify(filters) }),
    },
    { query: { placeholderData: keepPreviousData, retry: retryUnlessEnvironment } },
  );

  // The relations of the table, and what names the rows a page points at (revision 15).
  const relations = useMemo(
    () =>
      new Map(
        table.columns.flatMap((column) => {
          const relation = relationOf(tables, table, column.name);
          return relation ? [[column.name, relation] as const] : [];
        }),
      ),
    [tables, table],
  );
  const pointed = usePointedLabels(ids, revision, relations, rows.data?.rows);
  const showRelated = useCallback(
    (relation: Relation, value: string) =>
      onSearch({
        table: relation.table.name,
        filters: [{ column: relation.column, op: "eq", value }],
      }),
    [onSearch],
  );

  const columns = useMemo(
    () =>
      table.columns.map((column) =>
        helper.accessor((row) => row[column.name], {
          id: column.name,
          size: widthOf(column),
          meta: { label: column.name },
          cell: (info) => {
            const text = cellText(info.getValue());
            if (text === null) return <span className="text-muted-foreground italic">null</span>;
            const relation = relations.get(column.name);
            if (relation !== undefined) {
              // What names the row it points at, which leads to it in its table.
              const name = pointed.get(column.name)?.get(text);
              return (
                <button
                  type="button"
                  title={`${name === undefined ? "" : `${name} · `}${text} : sa ligne de ${relation.table.name}`}
                  onClick={() => showRelated(relation, text)}
                  data-relation=""
                  className={cn(
                    // A target of 24 px at least; truncated inside, which would clip the hit area.
                    "hit-area flex max-w-full text-left",
                    textLink,
                    name !== undefined && "font-sans text-sm",
                  )}
                >
                  <span className="truncate">{name ?? text}</span>
                </button>
              );
            }
            return (
              <span title={text} className="block truncate">
                {text}
              </span>
            );
          },
        }),
      ),
    [table, relations, pointed, showRelated],
  );
  const layout = useColumnLayout(`data:${ids.projectId}:${table.name}`, names, []);
  const grid = useTable({
    features: layoutFeatures,
    columns,
    data: rows.data?.rows ?? [],
    columnResizeMode: "onEnd",
    defaultColumn: { minSize: MIN_WIDTH, maxSize: MAX_WIDTH },
    state: layout.state,
    onColumnVisibilityChange: layout.onColumnVisibilityChange,
    onColumnOrderChange: layout.onColumnOrderChange,
    onColumnSizingChange: layout.onColumnSizingChange,
    onColumnPinningChange: layout.onColumnPinningChange,
  });

  const queryClient = useQueryClient();
  const reread = () =>
    queryClient.invalidateQueries({
      queryKey: getListEnvironmentRowsQueryKey(ids.projectId, ids.environmentId, table.name),
    });
  const insert = useInsertEnvironmentRow();
  const insertMany = useInsertEnvironmentRows();
  const [bulkOpen, setBulkOpen] = useState(false);
  const update = useUpdateEnvironmentRow();
  const remove = useDeleteEnvironmentRows();
  const where = { projectId: ids.projectId, environmentId: ids.environmentId, table: table.name };
  // Chosen by their key: a row read again stays chosen, one another page shows is not.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<RowOpened>();
  // The rows a deletion asks of, kept while its dialog closes.
  const [deleting, setDeleting] = useState<AdminRowsRowsItem[]>([]);
  const [asking, setAsking] = useState(false);
  const askDelete = (doomed: AdminRowsRowsItem[]) => {
    setDeleting(doomed);
    setAsking(true);
  };
  const pointing = usePointingRows({
    ids,
    revision,
    tables,
    table,
    rows: deleting,
    enabled: asking,
  });
  /** The rows that point at the one about to be deleted, in their table: the question closes. */
  const showPointing = (item: Pointing) => {
    setAsking(false);
    onSearch({
      table: item.table,
      filters: [{ column: item.columns[0]!, op: "eq", value: cellText(item.value) ?? "" }],
    });
  };
  const [said, setSaid] = useState<string>();
  const shown = rows.data?.rows ?? [];
  const picked = shown.filter((row) => chosen.has(keyText(table, row)));
  const choose = (row: AdminRowsRowsItem, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(keyText(table, row));
    else next.delete(keyText(table, row));
    setChosen(next);
  };
  const close = useCallback(() => setOpened(undefined), []);

  /** Sends the panel's values: a new row, or the changes of the one it shows. */
  const save = async (values: Record<string, unknown>) => {
    try {
      const { row } =
        opened?.mode === "row"
          ? await update.mutateAsync({ ...where, data: { key: keyOf(table, opened.row), values } })
          : await insert.mutateAsync({ ...where, data: { values } });
      setOpened({ mode: "row", row, side: opened?.side ?? "form" });
      return row;
    } catch (error) {
      throw new Error(writeFailure(error, table));
    } finally {
      void reread();
    }
  };

  /** Adds the rows pasted, all or none (revision 15). */
  const addRows = async (values: Record<string, unknown>[]) => {
    try {
      const { rows: added } = await insertMany.mutateAsync({ ...where, data: { rows: values } });
      setSaid(`${countOf(added.length, "ligne ajoutée", "lignes ajoutées")}.`);
    } catch (error) {
      throw new Error(writeFailure(error, table));
    } finally {
      void reread();
    }
  };

  /** Deletes the rows asked, by their keys: the panel of one of them closes. */
  const deleteRows = async (doomed: readonly AdminRowsRowsItem[]) => {
    try {
      const { deleted } = await remove.mutateAsync({
        ...where,
        data: { keys: doomed.map((row) => keyOf(table, row)) },
      });
      const gone = new Set(doomed.map((row) => keyText(table, row)));
      setChosen(new Set([...chosen].filter((key) => !gone.has(key))));
      if (opened?.mode === "row" && gone.has(keyText(table, opened.row))) setOpened(undefined);
      setSaid(`${countOf(deleted, "ligne supprimée", "lignes supprimées")}.`);
    } catch (error) {
      // A statement refused deleted nothing; only a request left without an answer may have.
      throw new Error(
        answerLost(error)
          ? `Rien n'est supprimé, sauf si la réponse s'est perdue : ${writeFailure(error, table)}`
          : `Rien n'est supprimé. ${writeFailure(error, table)}`,
      );
    } finally {
      void reread();
    }
  };

  const total = rows.data?.total;
  const pages = total === undefined ? undefined : Math.max(1, Math.ceil(total / PAGE_ROWS));
  const go = (next: Partial<DataSearch>) => onSearch({ ...search, table: table.name, ...next });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterAsked, setFilterAsked] = useState<FilterAsked>();
  const shownColumn = (id: string) => grid.state.columnVisibility[id] !== false;
  const sortBy = (column: string) => {
    // Up, down, then back to the order of the key.
    if (sort !== column) go({ sort: column, order: "asc", page: undefined });
    else if (order === "asc") go({ order: "desc", page: undefined });
    else go({ sort: undefined, order: undefined, page: undefined });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-2 text-sm">
          <label htmlFor="data-table">Table</label>
          <Select
            id="data-table"
            value={table.name}
            // Another table: its first page, with no sort and no filter.
            onChange={(event) => onSearch({ table: event.target.value })}
            className="font-mono"
          >
            {tables.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </Select>
        </span>
        <FiltersPanel
          table={table}
          filters={filters}
          onChange={(next) => go({ filters: next.length > 0 ? next : undefined, page: undefined })}
          open={filtersOpen}
          onOpenChange={(open) => {
            setFiltersOpen(open);
            if (!open) setFilterAsked(undefined);
          }}
          asked={filterAsked}
        />
        <ColumnsPanel table={grid} save={layout.save} reset={layout.reset} />
        {writable && (
          <>
            <Button
              size="sm"
              onClick={() => {
                setSaid(undefined);
                setOpened({ mode: "new", side: opened?.side ?? "form" });
              }}
            >
              <Plus aria-hidden /> Ajouter une ligne
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSaid(undefined);
                setBulkOpen(true);
              }}
            >
              <ListPlus aria-hidden /> Ajouter en lot
            </Button>
            {picked.length > 0 && (
              <Button variant="destructive" size="sm" onClick={() => askDelete(picked)}>
                <Trash2 aria-hidden /> Supprimer {countOf(picked.length, "ligne")}
              </Button>
            )}
          </>
        )}
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {said}
        </p>
      </div>
      {readOnly !== undefined && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{readOnly}</span>
        </p>
      )}
      {!rows.data ? (
        rows.isError ? (
          <LoadError onRetry={rows.refetch}>{failureOf(rows.error)}</LoadError>
        ) : (
          <p className="text-sm text-muted-foreground">Lecture des lignes…</p>
        )
      ) : (
        <>
          <StaleNotice query={rows}>
            Les lignes n'ont pas pu être relues : la page montre la dernière lecture.
          </StaleNotice>
          <div className="min-w-0 overflow-x-auto rounded-xl border">
            <table
              aria-label={`Lignes de ${table.name}`}
              aria-busy={rows.isPlaceholderData}
              className={cn(
                "w-full border-separate border-spacing-0 text-sm transition-opacity duration-base ease-move",
                rows.isPlaceholderData && "opacity-60 delay-wait",
              )}
              style={{ minWidth: grid.getTotalSize() }}
            >
              <thead>
                {grid.getHeaderGroups().map((group) => (
                  <tr key={group.id}>
                    <th
                      scope="col"
                      className="sticky left-0 z-1 border-b bg-background px-2 py-1.5 text-left align-top pointer-coarse:py-3 pointer-coarse:pl-6"
                    >
                      {writable ? (
                        // The label is its target, 24 px (44 under a finger): a pseudo-element
                        // of a checkbox draws in Chromium only.
                        <label className={box}>
                          <input
                            type="checkbox"
                            aria-label="Choisir les lignes de la page"
                            checked={shown.length > 0 && picked.length === shown.length}
                            ref={(input) => {
                              if (input)
                                input.indeterminate =
                                  picked.length > 0 && picked.length < shown.length;
                            }}
                            disabled={shown.length === 0}
                            onChange={(event) =>
                              setChosen(
                                event.target.checked
                                  ? new Set(shown.map((row) => keyText(table, row)))
                                  : new Set(),
                              )
                            }
                            className="size-4 accent-primary pointer-coarse:size-5"
                          />
                        </label>
                      ) : (
                        <span className="sr-only">Ligne</span>
                      )}
                    </th>
                    {group.headers.map((header) => {
                      const column = table.columns.find((item) => item.name === header.column.id)!;
                      const said = columnSaid(table, column);
                      const sorted = sort === column.name;
                      const under = sorted ? `${said} · ${orderSaid(column.type, order)}` : said;
                      return (
                        <th
                          key={header.id}
                          scope="col"
                          aria-sort={ariaSort(sorted, order === "desc")}
                          style={{ width: header.getSize() }}
                          // Room above and below its sort button for a finger, 44 px.
                          className="relative border-b bg-background px-3 py-1.5 text-left align-top font-medium pointer-coarse:py-3"
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            {/* Apart enough that a short name (« id ») keeps the room of a target
                                beside the button of the menu. */}
                            <span className="flex items-start gap-2">
                              {/* A name of the code breaks anywhere rather than be cut: a cut
                                  would clip the target of its button. */}
                              <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                                <SortButton
                                  label={column.name}
                                  direction={ariaSort(sorted, order === "desc")}
                                  onClick={() => sortBy(column.name)}
                                >
                                  {breakable(column.name)}
                                </SortButton>
                              </span>
                              <ColumnMenu
                                name={column.name}
                                sorted={sorted ? order : undefined}
                                onSort={(next) =>
                                  go({ sort: column.name, order: next, page: undefined })
                                }
                                onFilter={(from) => {
                                  setFilterAsked({ column: column.name, from });
                                  setFiltersOpen(true);
                                }}
                                onHide={() => header.column.toggleVisibility(false)}
                                moves={{
                                  left:
                                    columnMove(grid, column.name, -1, shownColumn) !== undefined,
                                  right:
                                    columnMove(grid, column.name, 1, shownColumn) !== undefined,
                                }}
                                onMove={(by) => {
                                  const change = columnMove(grid, column.name, by, shownColumn);
                                  if (change) layout.save(change);
                                }}
                                editor={editor(column.name)}
                              />
                            </span>
                            <span
                              className="truncate text-xs font-normal text-muted-foreground"
                              title={under}
                            >
                              {under}
                            </span>
                          </span>
                          <ResizeHandle
                            label={column.name}
                            width={header.getSize()}
                            onPointerDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onResize={(width) =>
                              grid.setColumnSizing((old) => ({
                                ...old,
                                [header.column.id]: clampWidth(width),
                              }))
                            }
                            active={header.column.getIsResizing()}
                          />
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {grid.getRowModel().rows.map((row) => {
                  const values = row.original;
                  const named = keySaid(table, values);
                  const open =
                    opened?.mode === "row" && keyText(table, opened.row) === keyText(table, values);
                  const pickedHere = chosen.has(keyText(table, values));
                  const show = (side: RowSide) => {
                    setSaid(undefined);
                    setOpened({ mode: "row", row: values, side });
                  };
                  return (
                    <tr
                      key={row.id}
                      className={
                        // Opaque, as the chosen run: the pinned first cell covers what scrolls.
                        // On a chosen row, the blue of a link is under 4.5:1 in the light
                        // theme: a relation reads in the colour of the text, underlined.
                        open || pickedHere
                          ? "[&_[data-relation]]:text-foreground [&_[data-relation]]:underline [&>td]:bg-selected"
                          : "[&>td]:bg-background hover:[&>td]:bg-row-hover"
                      }
                    >
                      <td className="sticky left-0 z-1 border-b px-2 py-1 pointer-coarse:pl-6">
                        <span className="flex items-center gap-1">
                          {writable && (
                            <label className={box}>
                              <input
                                type="checkbox"
                                aria-label={`Choisir la ligne ${named}`}
                                checked={pickedHere}
                                onChange={(event) => choose(values, event.target.checked)}
                                className="size-4 accent-primary pointer-coarse:size-5"
                              />
                            </label>
                          )}
                          <IconButton
                            label={`Ouvrir la ligne ${named}`}
                            title="Ouvrir la ligne"
                            aria-pressed={open && opened.side === "form"}
                            onClick={() => show("form")}
                          >
                            <PanelRight aria-hidden />
                          </IconButton>
                          <IconButton
                            label={`Voir la ligne ${named} en JSON`}
                            title="Voir la ligne en JSON"
                            aria-pressed={open && opened.side === "json"}
                            onClick={() => show("json")}
                          >
                            <Braces aria-hidden />
                          </IconButton>
                        </span>
                      </td>
                      {row.getVisibleCells().map((cell) => (
                        <td
                          key={cell.id}
                          style={{ width: cell.column.getSize(), maxWidth: cell.column.getSize() }}
                          className="border-b px-3 py-1.5 font-mono text-xs"
                        >
                          <grid.FlexRender cell={cell} />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.data.rows.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                {filters.length > 0
                  ? "Aucune ligne ne passe ces filtres."
                  : `La table ${table.name} n'a aucune ligne.`}
              </p>
            )}
          </div>
          <nav aria-label="Pages de lignes" className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              {numbers.format(total ?? 0)} {total === 1 ? "ligne" : "lignes"} · page{" "}
              {numbers.format(page)} sur {numbers.format(pages ?? 1)}
            </span>
            <IconButton
              size="icon-sm"
              label="Page précédente"
              disabled={page <= 1}
              onClick={() => go({ page: page - 1 > 1 ? page - 1 : undefined })}
            >
              <ChevronLeft aria-hidden />
            </IconButton>
            <IconButton
              size="icon-sm"
              label="Page suivante"
              disabled={pages === undefined || page >= pages}
              onClick={() => go({ page: page + 1 })}
            >
              <ChevronRight aria-hidden />
            </IconButton>
          </nav>
        </>
      )}
      {opened && (
        <RowPanel
          ids={ids}
          tables={tables}
          table={table}
          opened={opened}
          writable={writable}
          said={(column) => columnSaid(table, column)}
          onSide={(side) => setOpened({ ...opened, side })}
          onSave={save}
          onDelete={() => {
            if (opened.mode === "row") askDelete([opened.row]);
          }}
          onClose={close}
        />
      )}
      <BulkRowsDialog
        table={table}
        revision={revision}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onAdd={addRows}
      />
      <DeleteRowsDialog
        table={table.name}
        environment={environment}
        keys={deleting.map((row) => keySaid(table, row))}
        pointing={pointing}
        open={asking}
        onOpenChange={setAsking}
        onDelete={() => deleteRows(deleting)}
        onShow={showPointing}
      />
    </div>
  );
}
