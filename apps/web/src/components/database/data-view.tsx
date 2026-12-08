import { Popover } from "@base-ui/react/popover";
import { keepPreviousData } from "@tanstack/react-query";
import { createColumnHelper, useTable } from "@tanstack/react-table";
import { ChevronLeft, ChevronRight, Filter, Plus, X } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";

import { useListEnvironmentRows } from "#src/api/generated/api";
import type {
  AdminRowsRowsItem,
  AdminTablesTablesItem,
  AdminTablesTablesItemColumnsItem,
} from "#src/api/generated/api.schemas";
import { LoadError, StaleNotice } from "#src/components/load-state";
import { ColumnsPanel } from "#src/components/table/columns-panel";
import { ResizeHandle } from "#src/components/table/resize-handle";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { ariaSort, SortButton } from "#src/components/ui/sort-header";
import type { EnvironmentPlace } from "#src/lib/links";
import { failureOf, retryUnlessEnvironment } from "#src/lib/runs";
import {
  clampWidth,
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

const TIME = /^(timestamp|date|time)/;

/** The width a column starts at, by what its type writes. */
function widthOf(type: string) {
  if (type === "uuid") return 300;
  if (TIME.test(type)) return 220;
  if (/^(integer|smallint|bigint|real|double|numeric|boolean)/.test(type)) return 110;
  if (/^jsonb?$/.test(type)) return 260;
  return 180;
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

/** The filters of the rows, kept all: each said, removed by its cross; another added below. */
function FiltersPanel({
  table,
  filters,
  onChange,
}: {
  table: AdminTablesTablesItem;
  filters: readonly DataFilter[];
  onChange: (filters: DataFilter[]) => void;
}) {
  const [column, setColumn] = useState(table.columns[0]?.name ?? "");
  const [op, setOp] = useState<FilterOp>("eq");
  const [value, setValue] = useState("");
  const add = (event: FormEvent) => {
    event.preventDefault();
    onChange([...filters, { column, op, ...(!NO_VALUE.has(op) && { value }) }]);
    setValue("");
  };
  return (
    <PopoverRoot>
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
      <PopoverPopup className="flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3">
        <Popover.Title className="text-sm font-semibold">Filtres de {table.name}</Popover.Title>
        {filters.length === 0 ? (
          <p className="text-sm text-muted-foreground">Toutes les lignes, sans filtre.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {filters.map((filter, index) => {
              const said = `${filter.column} ${OP_SAID[filter.op]}${NO_VALUE.has(filter.op) ? "" : ` ${filter.value ?? ""}`}`;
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
              onChange={(event) => setColumn(event.target.value)}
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
              onChange={(event) => setOp(event.target.value as FilterOp)}
            >
              {FILTER_OPS.map((item) => (
                <option key={item} value={item}>
                  {OP_SAID[item]}
                </option>
              ))}
            </Select>
          </div>
          {!NO_VALUE.has(op) && (
            <Input
              aria-label="Valeur"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              className="font-mono"
            />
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
            <Button type="submit" size="sm" disabled={column === ""}>
              <Plus aria-hidden />
              Ajouter le filtre
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </PopoverRoot>
  );
}

/**
 * The rows of a table of the code, a page at a time, as the admin API of the environment reads
 * them: sorted by a column then by the key, kept by filters, in columns each viewer arranges. It
 * changes nothing (lot 9: the writes come after).
 */
export function DataView({
  ids,
  tables,
  search,
  onSearch,
}: {
  ids: EnvironmentPlace;
  tables: readonly AdminTablesTablesItem[];
  search: DataSearch;
  onSearch: (search: DataSearch) => void;
}) {
  const table = tables.find((item) => item.name === search.table) ?? tables[0];
  if (!table) {
    return <p className="text-sm text-muted-foreground">Le code ne déclare aucune table.</p>;
  }
  return (
    // Another table, another grid: its layout, its filters typed.
    <TableRows
      key={table.name}
      ids={ids}
      tables={tables}
      table={table}
      search={search}
      onSearch={onSearch}
    />
  );
}

function TableRows({
  ids,
  tables,
  table,
  search,
  onSearch,
}: {
  ids: EnvironmentPlace;
  tables: readonly AdminTablesTablesItem[];
  table: AdminTablesTablesItem;
  search: DataSearch;
  onSearch: (search: DataSearch) => void;
}) {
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

  const columns = useMemo(
    () =>
      table.columns.map((column) =>
        helper.accessor((row) => row[column.name], {
          id: column.name,
          size: widthOf(column.type),
          meta: { label: column.name },
          cell: (info) => {
            const text = cellText(info.getValue());
            return text === null ? (
              <span className="text-muted-foreground italic">null</span>
            ) : (
              <span title={text} className="block truncate">
                {text}
              </span>
            );
          },
        }),
      ),
    [table],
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

  const total = rows.data?.total;
  const pages = total === undefined ? undefined : Math.max(1, Math.ceil(total / PAGE_ROWS));
  const go = (next: Partial<DataSearch>) => onSearch({ ...search, table: table.name, ...next });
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
        />
        <ColumnsPanel table={grid} save={layout.save} reset={layout.reset} />
      </div>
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
                          // Room around its sort button for a finger, 44 px: above and below, and left of
                          // the first, which the start of the grid would cut.
                          className="relative border-b bg-background px-3 py-1.5 text-left align-top font-medium pointer-coarse:py-3 pointer-coarse:first:pl-6"
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            {/* A name of the code breaks anywhere rather than be cut: a cut would
                                clip the target of its button. */}
                            <span className="font-mono text-xs [overflow-wrap:anywhere]">
                              <SortButton
                                label={column.name}
                                direction={ariaSort(sorted, order === "desc")}
                                onClick={() => sortBy(column.name)}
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
                {grid.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-row-hover">
                    {row.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        style={{ width: cell.column.getSize(), maxWidth: cell.column.getSize() }}
                        className="border-b px-3 py-1.5 font-mono text-xs pointer-coarse:first:pl-6"
                      >
                        <grid.FlexRender cell={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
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
    </div>
  );
}
