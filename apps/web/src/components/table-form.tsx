import type { IndexedTable, TableColumn, TableEdit, TableReference } from "@repo/element-index";
import { isSqlName } from "@repo/element-index";
import type { OldVersionColumn } from "@repo/schemas";
import { Plus, X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  ColumnConstraintsButton,
  columnChipsOf,
  columnConstrainable,
} from "#src/components/column-constraints";
import { ColumnDefaultButton, type SetDefault } from "#src/components/column-default";
import { type ColumnTypeChoice, ColumnTypeButton, TYPE_NAMES } from "#src/components/column-type";
import { Chips } from "#src/components/field-table";
import { FormError } from "#src/components/form";
import {
  type ColumnRow,
  ColumnRowFields,
  columnOfRow,
  emptyColumnRow,
} from "#src/components/table-columns";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { i18n } from "#src/i18n/i18n";
import { listOf } from "#src/lib/format";
import { wordsOf } from "#src/lib/type-words";

// The form of a table (gardening test of 2026-12-14, J3): its columns, each renamed, made optional
// or required, or taken off, and one added with the row of « Nouvelle table », written in its file.
// A rename goes through TypeScript, which renames the code that reads the column too; the migration
// is written at the commit, as for any change of the tables. Each column's constraints, as chips,
// and the popover that writes them (J23, column-constraints.tsx); the checks of the code under
// the columns, read only.

/** What the form writes; read only without. */
export interface TableFormEdits {
  edit: (edit: TableEdit) => Promise<string | undefined>;
  /** Renames a column, and the code that reads it: why not, or nothing. */
  rename: (column: TableColumn, name: string) => Promise<string | undefined>;
}

const typeWord = (type: string) => {
  // Not in the list: « Nouvelle table » does not write them.
  if (type === "time") return i18n.t("fields:table.time");
  if (type === "json" || type === "jsonb") return "JSON";
  const name = TYPE_NAMES[type];
  return name === undefined ? type : wordsOf(name);
};

/** The type of a column in words: a relation by the table it points at, a list as such. */
function typeOf(column: TableColumn, tables: readonly TableReference[]) {
  if (column.references) {
    const variable = column.references.table;
    const target = tables.find((table) => table.declaredAs === variable);
    return i18n.t("fields:table.relation", { table: target?.name ?? variable });
  }
  const words = column.values ? wordsOf("enum") : typeWord(column.type);
  return column.array ? i18n.t("fields:table.arrayOf", { type: words }) : words;
}

/** A string literal's value: `"prévu"` is prévu. */
function stringOf(code: string) {
  if (!code.startsWith('"')) return undefined;
  try {
    const value: unknown = JSON.parse(code);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What a row takes when it gives none: in words, a value as it reads, or code as written. */
function defaultOf(column: TableColumn): { said: string; code?: boolean } | undefined {
  const given = column.default;
  if (given !== undefined) {
    if (given.startsWith("sql`")) return { said: i18n.t("fields:default.madeByDatabase") };
    if (given === "true") return { said: i18n.t("fields:default.yes") };
    if (given === "false") return { said: i18n.t("fields:default.no") };
    const text = stringOf(given);
    return text === undefined ? { said: given, code: true } : { said: text };
  }
  if (column.defaultNow) return { said: i18n.t("fields:default.writeTime") };
  return column.filled ? { said: i18n.t("fields:default.filledByDatabase") } : undefined;
}

/**
 * What a column's row is known by, as the text changes: its name, not its place, which every change
 * above it moves (an import added by the first constraint). With its rank for a name written twice,
 * in code being typed.
 */
function keyOf(columns: readonly TableColumn[], index: number) {
  const { name } = columns[index]!;
  return columns.findIndex((column) => column.name === name) === index ? name : `${name}:${index}`;
}

/**
 * Where the name of a column is in the text, its definition starting at `definition`: `nom: text()`,
 * `"nom": text()`. None when something else stands between them, a comment say.
 */
export function keyOffset(text: string, name: string, definition: number) {
  const escaped = name.replaceAll(/[$.*+?^()[\]{}|]/g, "\\$&");
  const match = new RegExp(`(["']?)${escaped}\\1\\s*:\\s*$`).exec(text.slice(0, definition));
  return match ? match.index + (match[1]?.length ?? 0) : undefined;
}

export function TableForm({
  table,
  place,
  tables,
  edits,
  locked = false,
  oldVersionColumns = [],
}: {
  table: IndexedTable;
  /** Its place among the tables of its file, from 0: where a column is added. */
  place: number;
  /** The tables a relation can point at. */
  tables: readonly TableReference[];
  edits?: TableFormEdits | undefined;
  /** Nothing is written now: the file is read only, or a merge is on its way. */
  locked?: boolean;
  /** The columns the old versions of the workflows use: none of them is removed (step 9). */
  oldVersionColumns?: readonly OldVersionColumn[] | undefined;
}) {
  const { t } = useTranslation(["fields", "common"]);
  const titleId = useId();
  const rulesId = useId();
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState<ColumnRow>();
  const [sending, setSending] = useState(false);
  const added = useRef<HTMLFormElement>(null);
  const opened = adding !== undefined;
  useEffect(() => {
    if (opened) added.current?.querySelector<HTMLInputElement>("[data-column-name]")?.focus();
  }, [opened]);
  const disabled = !edits || locked || sending;

  /** Writes a change, its refusal said under the columns. */
  const write = async (made: () => Promise<string | undefined>) => {
    setSending(true);
    setError(undefined);
    try {
      const refused = await made();
      setError(refused);
      return refused;
    } finally {
      setSending(false);
    }
  };

  const add = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    if (!edits || !adding) return;
    const refused = await write(() =>
      edits.edit({ kind: "column-add", table: place, column: columnOfRow(adding, tables) }),
    );
    if (refused === undefined) setAdding(undefined);
  };

  const head = "px-3 py-2 font-medium whitespace-nowrap";
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={titleId} className="font-mono text-sm font-semibold">
          {table.name ?? table.declaredAs ?? "table"}
        </h2>
        {table.declaredAs && (
          <p className="text-xs text-muted-foreground">
            <Trans
              t={t}
              i18nKey="table.readBy"
              values={{ name: table.declaredAs }}
              components={{ code: <code className="font-mono" /> }}
            />
          </p>
        )}
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table
          aria-label={
            table.name === undefined
              ? t("table.columns")
              : t("table.columnsOf", { name: table.name })
          }
          className="w-full text-sm"
        >
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              {/* The names read whole; the constraints, as chips, take the room left. */}
              <th
                scope="col"
                // Over the card, as its row is: the cells pass under it.
                className={`${head} sticky left-0 z-1 w-1/4 bg-card bg-linear-to-r from-muted/50 to-muted/50`}
              >
                {t("heads.column")}
              </th>
              <th scope="col" className={head}>
                {t("heads.type")}
              </th>
              <th scope="col" className={head}>
                {t("heads.optional")}
              </th>
              <th scope="col" className={head}>
                {t("heads.default")}
              </th>
              <th scope="col" className={head}>
                {t("heads.constraints")}
              </th>
              <th scope="col" className="px-1">
                <span className="sr-only">{t("heads.remove")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {table.columns.map((column, index) => (
              <ColumnLine
                key={keyOf(table.columns, index)}
                column={column}
                type={typeOf(column, tables)}
                disabled={disabled}
                onRename={(name) => write(() => edits!.rename(column, name))}
                onOptional={(optional) =>
                  write(() =>
                    edits!.edit({ kind: "column-optional", at: column.at.from, optional }),
                  )
                }
                onRemove={() =>
                  write(async () => {
                    const using = oldVersionColumns.filter(
                      (use) => use.table === table.name && use.column === column.name,
                    );
                    if (using.length > 0) {
                      // Its runs left on that version would fail at the step that names it.
                      return t("table.usedByVersions", {
                        count: using.length,
                        versions: listOf(
                          using.map(({ slug, version }) => t("table.versionOf", { version, slug })),
                        ),
                        column: column.name,
                      });
                    }
                    return edits!.edit({ kind: "column-remove", at: column.at.from });
                  })
                }
                onType={(choice) =>
                  write(() =>
                    edits!.edit({
                      kind: "column-type",
                      table: place,
                      column: column.name,
                      ...choice,
                    }),
                  )
                }
                tables={tables}
                onDefault={(value) =>
                  edits!.edit({
                    kind: "column-default",
                    table: place,
                    column: column.name,
                    ...(value === undefined ? {} : { default: value }),
                  })
                }
                // Read by what the form cannot write now: its button stays, its field does not.
                defaultDisabled={!edits || locked}
                constraints={
                  columnConstrainable(column) && (
                    // Its fields say their own refusal, as a drawer's settings do.
                    <ColumnConstraintsButton
                      column={column}
                      disabled={!edits || locked}
                      onConstrain={(constraints, from) =>
                        edits!.edit({
                          kind: "column-constraints",
                          table: place,
                          column: column.name,
                          constraints,
                          from,
                        })
                      }
                      onUnique={(unique) =>
                        edits!.edit({
                          kind: "column-unique",
                          table: place,
                          column: column.name,
                          unique,
                        })
                      }
                    />
                  )
                }
              />
            ))}
          </tbody>
        </table>
      </div>
      {table.checks && table.checks.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 id={rulesId} className="text-xs font-medium text-muted-foreground">
            {t("table.rules")}
          </h3>
          <ul aria-labelledby={rulesId} className="flex flex-col gap-1">
            {table.checks.map((check) => (
              <li
                key={check.at.from}
                className="rounded-md border bg-muted/40 px-2 py-1 font-mono text-[11px] break-all"
              >
                {check.code}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t("table.rulesHint")}</p>
        </div>
      )}
      {adding ? (
        <form
          ref={added}
          noValidate
          aria-label={t("column.newOne")}
          onSubmit={(formEvent) => void add(formEvent)}
          className="flex flex-col gap-2 rounded-lg border p-3"
        >
          <ColumnRowFields
            row={adding}
            said={adding.name.trim() || t("column.new")}
            place={table.columns.length + 1}
            tables={tables}
            onChange={(change) => setAdding({ ...adding, ...change })}
            onRemove={() => setAdding(undefined)}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(undefined)}>
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={disabled}>
              {t("column.addThis")}
            </Button>
          </div>
        </form>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={disabled}
          onClick={() => setAdding(emptyColumnRow(1))}
        >
          <Plus aria-hidden /> {t("column.add")}
        </Button>
      )}
      <FormError message={error} />
    </section>
  );
}

/** A column of the table: its name written when the field is left or on Entrée, Échap undoing it. */
function ColumnLine({
  column,
  type,
  disabled,
  onRename,
  onOptional,
  onRemove,
  onType,
  tables,
  onDefault,
  defaultDisabled,
  constraints,
}: {
  column: TableColumn;
  type: string;
  disabled: boolean;
  onRename: (name: string) => Promise<string | undefined>;
  onOptional: (optional: boolean) => Promise<string | undefined>;
  onRemove: () => Promise<string | undefined>;
  onType: (choice: ColumnTypeChoice) => Promise<string | undefined>;
  /** The tables a relation can point at. */
  tables: readonly TableReference[];
  onDefault: SetDefault;
  /** Its default is not written now. Not while another change is sent: its field says its own. */
  defaultDisabled: boolean;
  /** The button of its constraints; none for the key. */
  constraints: ReactNode;
}) {
  const { t } = useTranslation("fields");
  const [name, setName] = useState(column.name);
  const [wasName, setWasName] = useState(column.name);
  if (column.name !== wasName) {
    setWasName(column.name);
    setName(column.name);
  }
  const key = column.primaryKey === true;
  const keyNote = t("column.key");

  const rename = async () => {
    const next = name.trim();
    if (next === column.name) return;
    // A name a column cannot take goes back at once: the field said nothing was written.
    if (!isSqlName(next)) {
      setName(column.name);
      return;
    }
    if ((await onRename(next)) !== undefined) setName(column.name);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setName(column.name);
    }
  };
  const fill = defaultOf(column);
  return (
    <tr className="border-t">
      {/* In sight while the rest scrolls: whose constraints these are. */}
      <th scope="row" className="sticky left-0 z-1 bg-card px-2 py-1 text-left font-normal">
        <Input
          variant="inline"
          value={name}
          className="w-full min-w-32 font-mono"
          autoComplete="off"
          spellCheck={false}
          aria-label={t("column.name", { name: column.name })}
          disabled={disabled || key}
          title={key ? keyNote : undefined}
          onChange={(changed) => setName(changed.target.value)}
          onBlur={() => void rename()}
          onKeyDown={onKeyDown}
        />
      </th>
      <td className="px-3 py-1 whitespace-nowrap">
        <div className="flex items-center justify-between gap-1">
          <span>
            {type}
            {column.values && (
              <span className="block text-xs text-muted-foreground">
                {column.values.join(", ")}
              </span>
            )}
          </span>
          {/* The key, and a list of values of Postgres, stay the code's. */}
          {!key && !column.array && (
            <ColumnTypeButton
              column={column}
              tables={tables}
              disabled={defaultDisabled}
              onType={onType}
            />
          )}
        </div>
      </td>
      <td className="px-3 py-1">
        <Checkbox
          aria-label={t("column.optional", { name: column.name })}
          title={key ? keyNote : undefined}
          checked={!column.notNull && !key}
          disabled={disabled || key}
          onChange={(changed) => void onOptional(changed.target.checked)}
        />
      </td>
      <td className="px-3 py-1 text-xs text-muted-foreground">
        <div className="flex items-center justify-between gap-1">
          <span className={fill?.code ? "font-mono" : undefined}>{fill?.said}</span>
          <ColumnDefaultButton column={column} disabled={defaultDisabled} onDefault={onDefault} />
        </div>
      </td>
      <td className="px-3 py-1">
        <div className="flex min-w-48 items-center gap-1">
          {/* The chips take the cell, the button at its end: no chip under another. */}
          <div className="min-w-0 flex-1">
            <Chips chips={columnChipsOf(column)} />
          </div>
          {constraints}
        </div>
      </td>
      <td className="px-1 py-1">
        {!key && (
          <IconButton
            type="button"
            label={t("column.remove", { name: column.name })}
            disabled={disabled}
            onClick={() => void onRemove()}
          >
            <X aria-hidden />
          </IconButton>
        )}
      </td>
    </tr>
  );
}
