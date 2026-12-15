import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { type KeyboardEvent, useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { getListEnvironmentRowsQueryOptions, useListEnvironmentRows } from "#src/api/generated/api";
import {
  labelColumnOf,
  labelOf,
  RELATIONS_REVISION,
  type Relation,
} from "#src/components/database/relations";
import { Matched } from "#src/components/ui/completion";
import { Input } from "#src/components/ui/input";
import type { EnvironmentPlace } from "#src/lib/links";
import { retryUnlessEnvironment } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** How many rows the list of a relation shows: enough to choose, the rest by typing. */
const LISTED = 20;

/** How long typing rests before the rows are asked again. */
const REST_MS = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a text typed is a whole value of a key of `type`, as pasted: a uuid, a whole number.
 * Such a text is the value at once, as the field of a column takes it; any other is a search.
 */
function keyLike(type: string, text: string) {
  if (type === "uuid") return UUID.test(text.trim());
  if (/^(?:integer|bigint|smallint)$/.test(type)) return /^\d+$/.test(text.trim());
  return false;
}

/** A value of a key as its field writes it: a key is a text, a number or a bigint, never an object. */
const keyText = (value: unknown) =>
  value === null || value === undefined
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value as string | number | bigint | boolean);

/** A value that would only be refused: a key of another type is not asked for. */
const askable = (type: string, text: string) => keyLike(type, text) || type === "text";

/**
 * The field of a column that points at a row of another table (gardening test of 2026-12-13,
 * J9): typed, a search among the rows of that table by what names them (`nom`), whose list
 * chooses one; a whole key pasted is the value at once, as before. Away from it, the field shows
 * what names the row chosen, and its description the key.
 */
export function RelationField({
  ids,
  id,
  relation,
  value,
  disabled,
  readOnly,
  creating,
  placeholder,
  describedBy,
  required,
  onChange,
  onLabel,
}: {
  ids: EnvironmentPlace;
  /** The id of the field, which its label names. */
  id: string;
  relation: Relation;
  value: unknown;
  disabled: boolean;
  readOnly: boolean;
  creating: boolean;
  placeholder: string | undefined;
  describedBy: string;
  required: boolean;
  onChange: (value: unknown) => void;
  /** What names the row of the value, once known: said under the field with its key. */
  onLabel: (label: string | undefined) => void;
}) {
  const { t } = useTranslation("database");
  const listId = useId();
  const target = relation.table;
  const label = labelColumnOf(target);
  const keyType = target.columns.find((column) => column.name === relation.column)?.type ?? "";
  const searched = label ?? relation.column;
  const [typed, setTyped] = useState<string>();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // The row chosen in the list, whose name is known without asking it again.
  const [chosen, setChosen] = useState<{ value: unknown; label: string | undefined }>();
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed ?? ""), REST_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const place = [ids.projectId, ids.environmentId, target.name] as const;
  const options = { placeholderData: keepPreviousData, retry: retryUnlessEnvironment };
  const words = asked.trim();
  const found = useListEnvironmentRows(
    ...place,
    {
      limit: LISTED,
      sort: searched,
      ...(words !== "" && {
        filter: JSON.stringify([{ column: searched, op: "contains", value: words }]),
      }),
    },
    { query: { ...options, enabled: open && !readOnly } },
  );
  // A key pasted or typed whole: its row, which a search by name would not find.
  const byKey = useListEnvironmentRows(
    ...place,
    { limit: 1, filter: JSON.stringify([{ column: relation.column, op: "eq", value: words }]) },
    {
      query: {
        retry: retryUnlessEnvironment,
        enabled: open && label !== undefined && words !== "" && askable(keyType, words),
      },
    },
  );
  const current = keyText(value);
  // What names the row of the value: asked once per value, unless it was just chosen.
  const named = useListEnvironmentRows(
    ...place,
    { limit: 1, filter: JSON.stringify([{ column: relation.column, op: "eq", value: current }]) },
    {
      query: {
        retry: retryUnlessEnvironment,
        enabled:
          label !== undefined &&
          current !== "" &&
          askable(keyType, current) &&
          !(chosen !== undefined && keyText(chosen.value) === current),
      },
    },
  );
  const currentLabel =
    chosen !== undefined && keyText(chosen.value) === current
      ? chosen.label
      : named.data?.rows[0] === undefined
        ? undefined
        : labelOf(named.data.rows[0], label);
  useEffect(
    () => onLabel(current === "" ? undefined : currentLabel),
    [current, currentLabel, onLabel],
  );

  const rows = [
    ...(byKey.data?.rows ?? []),
    ...(found.data?.rows ?? []).filter(
      (row) =>
        !(byKey.data?.rows ?? []).some(
          (other) => keyText(other[relation.column]) === keyText(row[relation.column]),
        ),
    ),
  ];
  const optionId = (index: number) => `${listId}-${index}`;
  const close = () => {
    setOpen(false);
    setTyped(undefined);
  };
  const choose = (row: Record<string, unknown>) => {
    const chosenValue = row[relation.column];
    setChosen({ value: chosenValue, label: labelOf(row, label) });
    onChange(chosenValue);
    close();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) setOpen(true);
      else setActive(Math.min(active + 1, rows.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(Math.max(active - 1, 0));
    } else if (event.key === "Enter" && open && rows[active] !== undefined) {
      event.preventDefault();
      choose(rows[active]);
    } else if (event.key === "Escape" && open) {
      // The list closes, not the panel of the row.
      event.preventDefault();
      close();
    }
  };

  const shown = typed ?? (currentLabel !== undefined ? currentLabel : current);
  const listed = open && !readOnly && !disabled;
  return (
    <div className="relative min-w-0 flex-1">
      <Input
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={listed}
        aria-controls={listed ? listId : undefined}
        aria-activedescendant={listed && rows[active] !== undefined ? optionId(active) : undefined}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        autoComplete="off"
        spellCheck={false}
        value={shown}
        placeholder={placeholder ?? t("relation.search", { name: target.name })}
        readOnly={readOnly}
        disabled={disabled}
        onFocus={(event) => {
          if (readOnly) return;
          event.target.select();
          setActive(0);
          setOpen(true);
        }}
        onBlur={close}
        onKeyDown={onKeyDown}
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          setActive(0);
          setOpen(true);
          // A whole key is the value at once; emptied, a new row leaves the column to its default.
          if (keyLike(keyType, text)) onChange(text.trim());
          else if (text === "" && creating) onChange(undefined);
        }}
        className={cn(
          "min-w-0 font-mono text-xs",
          currentLabel !== undefined && typed === undefined && "font-sans text-sm",
        )}
      />
      {listed && (
        <div
          id={listId}
          role="listbox"
          aria-label={t("relation.rowsOf", { name: target.name })}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-popover p-1 text-sm shadow-md"
        >
          {rows.map((row, index) => {
            const name = labelOf(row, label);
            const key = keyText(row[relation.column]);
            return (
              <div
                key={key}
                id={optionId(index)}
                role="option"
                aria-selected={index === active}
                // Chosen before the field loses its focus, which would close the list.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(row)}
                onMouseMove={() => setActive(index)}
                className={cn(
                  "flex cursor-pointer flex-col rounded-md px-2 py-1",
                  index === active && "bg-selected",
                )}
              >
                {/* One element: each piece of a matched name would be a line of the column. */}
                {name !== undefined && (
                  <span className="truncate">
                    <Matched label={name} typed={words} />
                  </span>
                )}
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {name === undefined ? <Matched label={key} typed={words} /> : key}
                </span>
              </div>
            );
          })}
          {rows.length === 0 && (
            <p className="px-2 py-1 text-muted-foreground">
              {found.isError
                ? t("relation.unread")
                : found.isFetching || (typed ?? "") !== asked
                  ? t("relation.searching")
                  : words === ""
                    ? t("emptyTable", { name: target.name })
                    : t("relation.noMatch", { name: target.name, words })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** At most this many values in a filter `in`, as the admin API takes them. */
const MAX_IN = 100;

/**
 * What names the rows a page points at, per column that is a relation: one request per column,
 * by a list of the keys the page holds (`in`, revision 15). Before revision 15, or where the
 * table pointed at has no column that names its rows, nothing: the cells keep their keys.
 */
export function usePointedLabels(
  ids: EnvironmentPlace,
  revision: number,
  relations: ReadonlyMap<string, Relation>,
  rows: readonly Record<string, unknown>[] | undefined,
) {
  const asked = useMemo(
    () =>
      revision < RELATIONS_REVISION || rows === undefined
        ? []
        : [...relations].flatMap(([column, relation]) => {
            const label = labelColumnOf(relation.table);
            if (label === undefined) return [];
            const values = new Map<string, unknown>();
            for (const row of rows) {
              const value = row[column];
              if (value !== null && value !== undefined && typeof value !== "object") {
                values.set(String(value as string | number | boolean), value);
              }
            }
            if (values.size === 0) return [];
            // Sorted, so that the same page asks the same request whatever the order of its rows.
            const sorted = [...values]
              .toSorted(([a], [b]) => a.localeCompare(b))
              .slice(0, MAX_IN)
              .map(([, value]) => value);
            return [{ column, relation, label, values: sorted }];
          }),
    [revision, relations, rows],
  );
  const combine = useCallback(
    (results: { data?: { rows: Record<string, unknown>[] } | undefined }[]) =>
      new Map(
        asked.map((item, index) => [
          item.column,
          new Map(
            (results[index]?.data?.rows ?? []).flatMap((row) => {
              const key = row[item.relation.column];
              const name = labelOf(row, item.label);
              return key === null || key === undefined || name === undefined
                ? []
                : [[String(key as string | number), name] as const];
            }),
          ),
        ]),
      ),
    [asked],
  );
  return useQueries({
    queries: asked.map((item) =>
      getListEnvironmentRowsQueryOptions(
        ids.projectId,
        ids.environmentId,
        item.relation.table.name,
        {
          limit: MAX_IN,
          filter: JSON.stringify([{ column: item.relation.column, op: "in", value: item.values }]),
        },
        { query: { retry: retryUnlessEnvironment } },
      ),
    ),
    combine,
  });
}
