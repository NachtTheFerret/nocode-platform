import { Braces, ListTree, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type {
  AdminRowsRowsItem,
  AdminTablesTablesItem,
  AdminTablesTablesItemColumnsItem,
} from "#src/api/generated/api.schemas";
import {
  booleanOf,
  browserZone,
  choiceSaid,
  fieldOf,
  kindOf,
  NOT_A_NUMBER,
  numberKindOf,
  numberOf,
  typedOf,
} from "#src/components/database/column-kinds";
import { RelationField } from "#src/components/database/relation-field";
import { type Relation, relationOf } from "#src/components/database/relations";
import { JsonPreview } from "#src/components/json-preview";
import { Button } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { Switch } from "#src/components/ui/switch";
import { pressable } from "#src/components/ui/toggle-chip";
import type { EnvironmentPlace } from "#src/lib/links";
import { cn } from "#src/lib/utils";

/** A side of the panel of a row: its columns one by one, or the whole row in JSON. */
export type RowSide = "form" | "json";

/** What the panel shows: a row of the page, or a new one. */
export type RowOpened =
  | { mode: "row"; row: AdminRowsRowsItem; side: RowSide }
  | { mode: "new"; side: RowSide };

const SIDES: { value: RowSide; label: string; icon: React.ReactNode }[] = [
  { value: "form", label: "Formulaire", icon: <ListTree aria-hidden /> },
  { value: "json", label: "JSON", icon: <Braces aria-hidden /> },
];

/** The values of the primary key of a row, which name it to the admin API. */
export function keyOf(table: AdminTablesTablesItem, row: AdminRowsRowsItem) {
  return Object.fromEntries(table.primaryKey.map((name) => [name, row[name]]));
}

/** The key of a row as one text: what tells two rows apart in a selection. */
export function keyText(table: AdminTablesTablesItem, row: AdminRowsRowsItem) {
  return JSON.stringify(table.primaryKey.map((name) => row[name] ?? null));
}

/** The key of a row said to a person: `3f2c…` for one column, `(1, 2)` for more. */
export function keySaid(table: AdminTablesTablesItem, row: AdminRowsRowsItem) {
  const values = table.primaryKey.map((name) => {
    const value = row[name];
    if (value === null || value === undefined) return "null";
    return typeof value === "string" ? value : JSON.stringify(value);
  });
  return values.length === 1 ? values[0]! : `(${values.join(", ")})`;
}

/** A value as its field writes it: text as is, anything else as its JSON. */
function fieldText(value: unknown) {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Whether two values of a column are the same. */
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Whether a new row must give a column: not null, and nothing fills it. */
const requiredIn = (column: AdminTablesTablesItemColumnsItem) =>
  column.notNull && !column.hasDefault;

/** A number typed in the text of its field that is not one, or undefined. */
function numberProblem(column: AdminTablesTablesItemColumnsItem, value: unknown) {
  const kind = numberKindOf(column.type);
  if (kind === undefined || typeof value !== "string" || value.trim() === "") return undefined;
  return numberOf(value, kind) === undefined ? NOT_A_NUMBER[kind] : undefined;
}

/** What a write sends of a draft: the columns changed, or for a new row those given. */
export function valuesOf(draft: Record<string, unknown>, from: AdminRowsRowsItem | undefined) {
  return Object.fromEntries(
    Object.entries(draft).filter(([name, value]) =>
      from === undefined ? value !== undefined : !same(value, from[name]),
    ),
  );
}

/** The little buttons beside a field: « null », « Par défaut ». */
const besideField = cn(
  pressable,
  "shrink-0 rounded-md border px-2 py-0.5 font-mono text-xs text-muted-foreground aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-foreground",
);

/** What the field of a date, a date and time or a time is to the browser. */
const CLOCK_INPUT = {
  date: "date",
  instant: "datetime-local",
  timestamp: "datetime-local",
  time: "time",
};

/**
 * A field of a column, in the form side, by its type: a list of its values where its code gives
 * them (an enum, revision 7), a switch for a boolean, the browser's own field for a date, a date
 * and time or a time; any other column, or a value those cannot show, its text, sent as Postgres
 * reads it (a number, a uuid, a JSON). Empty, nothing for a new row, which takes the default. A
 * column that may be null has a « null » beside it, which empties the field.
 */
function ColumnField({
  ids,
  column,
  relation,
  said,
  value,
  creating,
  readOnly,
  onChange,
}: {
  ids: EnvironmentPlace;
  column: AdminTablesTablesItemColumnsItem;
  /** Where the column points, alone in a foreign key: its rows are chosen among those there. */
  relation: Relation | undefined;
  said: string;
  value: unknown;
  creating: boolean;
  readOnly: boolean;
  onChange: (value: unknown) => void;
}) {
  const id = useId();
  // What names the row a relation points at: its field shows it, its description the key.
  const [pointed, setPointed] = useState<string>();
  const isNull = value === null;
  const given = value !== undefined && !isNull;
  const kind = kindOf(column.type);
  const choices = column.values ?? [];
  // Read only, the text: a list that cannot change would only hide the others.
  const asChoice =
    choices.length > 0 &&
    !readOnly &&
    (!given || (typeof value === "string" && choices.includes(value)));
  const switched = kind === "boolean" ? booleanOf(value) : undefined;
  const asSwitch = kind === "boolean" && (!given || switched !== undefined);
  const clockKind = kind === "boolean" || kind === "text" ? undefined : kind;
  const clockText = clockKind && (given ? fieldOf(clockKind, value) : "");
  const asClock = clockKind !== undefined && clockText !== undefined;
  // A switch left alone in a new row says what it leaves: a field of the browser has no
  // placeholder, its description says it.
  const toDefault = creating && column.hasDefault && !given;
  const required = creating && requiredIn(column);
  const wrong = numberProblem(column, value);
  const numeric = numberKindOf(column.type);
  // A key, a number or a text: a relation chooses it among the rows of its table.
  const asRelation =
    relation !== undefined && (value === undefined || value === null || typeof value !== "object");
  const described = [
    said,
    required && "obligatoire",
    asRelation && pointed !== undefined && given && fieldText(value),
    asClock && clockKind === "instant" && `à l'heure de ${browserZone()}`,
    asClock && clockKind === "timestamp" && "sans fuseau",
    asClock && toDefault && "vide : sa valeur par défaut",
    // Its words in the list, its value as the code writes it here.
    asChoice && given && choiceSaid(value as string) !== value && `en base : ${value as string}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const placeholder = isNull ? "null" : toDefault ? "Valeur par défaut" : undefined;
  const field = {
    "aria-describedby": `${id}-type`,
    readOnly,
    disabled: isNull && !readOnly,
  };
  const restarted = choices.length > 0 ? choices[0] : kind === "boolean" ? false : "";
  // Emptied in a new row: given no more, so that it takes its default.
  const typed = (text: string, sent = text) => onChange(creating && text === "" ? undefined : sent);

  let control: React.ReactNode;
  if (asRelation) {
    control = (
      <RelationField
        ids={ids}
        id={id}
        relation={relation}
        value={value}
        disabled={field.disabled}
        readOnly={readOnly}
        creating={creating}
        placeholder={placeholder}
        describedBy={field["aria-describedby"]}
        required={required}
        onChange={onChange}
        onLabel={setPointed}
      />
    );
  } else if (asChoice) {
    control = (
      <Select
        id={id}
        aria-describedby={field["aria-describedby"]}
        disabled={field.disabled}
        value={given ? (value as string) : ""}
        onChange={(event) => typed(event.target.value)}
        wrapperClassName="min-w-0 flex-1"
        className="w-full text-sm"
      >
        {/* A new row may go back to leaving it out. */}
        {(creating || !given) && (
          <option value="">
            {isNull
              ? "null"
              : creating && column.hasDefault
                ? "Valeur par défaut"
                : "Aucune valeur"}
          </option>
        )}
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choiceSaid(choice)}
          </option>
        ))}
      </Select>
    );
  } else if (asSwitch) {
    control = (
      <>
        <Switch
          {...field}
          aria-labelledby={`${id}-label`}
          checked={switched === true}
          onCheckedChange={(checked) => onChange(checked)}
        />
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {isNull
            ? "null"
            : given
              ? switched
                ? "Oui"
                : "Non"
              : toDefault
                ? "Valeur par défaut"
                : "Aucune valeur"}
        </span>
        {creating && column.hasDefault && given && !readOnly && (
          <button
            type="button"
            aria-label={`${column.name} prend sa valeur par défaut`}
            onClick={() => onChange(undefined)}
            className={besideField}
          >
            Par défaut
          </button>
        )}
      </>
    );
  } else if (asClock) {
    control = (
      <Input
        {...field}
        id={id}
        type={CLOCK_INPUT[clockKind]}
        // The seconds too: a value that has some keeps them.
        step={clockKind === "date" ? undefined : 1}
        value={clockText}
        onChange={(event) => {
          const text = event.target.value;
          typed(text, text === "" ? "" : typedOf(clockKind, text));
        }}
        className="min-w-0 flex-1 font-mono text-xs"
      />
    );
  } else {
    control = (
      <Input
        {...field}
        id={id}
        value={fieldText(value)}
        placeholder={placeholder}
        // A comma on a phone's keypad too: `25,5` is read as `25.5`.
        inputMode={
          numeric === "integer" ? "numeric" : numeric === "decimal" ? "decimal" : undefined
        }
        aria-invalid={wrong !== undefined || undefined}
        aria-required={required || undefined}
        onChange={(event) => typed(event.target.value)}
        className="min-w-0 flex-1 font-mono text-xs"
      />
    );
  }
  return (
    <Field>
      <FieldLabel
        id={`${id}-label`}
        htmlFor={asSwitch ? undefined : id}
        className="font-mono text-xs"
      >
        {column.name}
      </FieldLabel>
      <div className="flex items-center gap-2">
        {control}
        {!column.notNull && !readOnly && (
          <button
            type="button"
            aria-pressed={isNull}
            aria-label={`${column.name} vaut null`}
            // Given a value again, a row starts where its field can show it: a boolean at
            // « Non », an enum at its first value.
            onClick={() => onChange(isNull ? (creating ? undefined : restarted) : null)}
            className={besideField}
          >
            null
          </button>
        )}
      </div>
      <FieldDescription id={`${id}-type`} className="text-xs">
        {described}
        {wrong !== undefined && <span className="block text-destructive">{wrong}</span>}
      </FieldDescription>
    </Field>
  );
}

/**
 * The JSON side of a row: read, the row with its objects folded at will, as the runs show a value;
 * written, its text, which must stay an object. Its draft is the form's: a change on one side is
 * on the other.
 */
function JsonSide({
  draft,
  writable,
  onChange,
}: {
  draft: Record<string, unknown>;
  writable: boolean;
  onChange: (draft: Record<string, unknown>) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState<string>();
  if (!writable || !editing) {
    return (
      <div className="flex flex-col gap-2">
        <div className="overflow-auto rounded-lg border bg-background p-2 font-mono text-xs">
          <JsonPreview value={draft} wrap />
        </div>
        {writable && (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => {
              setText(JSON.stringify(draft, null, 2));
              setInvalid(undefined);
              setEditing(true);
            }}
          >
            Modifier le JSON
          </Button>
        )}
      </div>
    );
  }
  return (
    <Field data-invalid={invalid !== undefined}>
      <FieldLabel htmlFor={id}>La ligne en JSON</FieldLabel>
      <textarea
        id={id}
        value={text}
        rows={Math.min(24, Math.max(6, text.split("\n").length + 1))}
        spellCheck={false}
        aria-invalid={invalid !== undefined}
        aria-describedby={`${id}-help`}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          try {
            const parsed = JSON.parse(next) as unknown;
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              setInvalid('Une ligne s\'écrit en objet : { "colonne": valeur }.');
              return;
            }
            setInvalid(undefined);
            onChange(parsed as Record<string, unknown>);
          } catch {
            setInvalid("Ce n'est pas du JSON : la ligne garde sa dernière forme valide.");
          }
        }}
        className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-xs outline-none hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/14"
      />
      <FieldDescription id={`${id}-help`} className="text-xs">
        {invalid ??
          "Chaque colonne par son nom ; une valeur en texte se lit dans le type de sa colonne."}
      </FieldDescription>
    </Field>
  );
}

/**
 * The panel of a row (F-base-de-donnees): its columns one by one or in JSON, « Formulaire | JSON »,
 * changed and saved where the data is written, deleted; or a new row, added. Over the page, not
 * modal, as the drawer of the Flux: Escape closes it. What the project refuses is said with its
 * words; a write without an answer may have been made, which the panel says.
 */
export function RowPanel({
  ids,
  tables,
  table,
  opened,
  writable,
  said,
  onSide,
  onSave,
  onDelete,
  onClose,
}: {
  ids: EnvironmentPlace;
  /** The tables of the code, which the relations of this one point at. */
  tables: readonly AdminTablesTablesItem[];
  table: AdminTablesTablesItem;
  opened: RowOpened;
  writable: boolean;
  /** What a column is, under its field. */
  said: (column: AdminTablesTablesItemColumnsItem) => string;
  onSide: (side: RowSide) => void;
  /** Settles with the row as the project wrote it, or rejects with what to say. */
  onSave: (values: Record<string, unknown>) => Promise<AdminRowsRowsItem>;
  onDelete: () => void;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const size = useDrawerWidth("data-row");
  const row = opened.mode === "row" ? opened.row : undefined;
  const creating = opened.mode === "new";
  const [draft, setDraft] = useState<Record<string, unknown>>(() => ({ ...row }));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  // What a write did, said on the row it wrote only: the panel of a new row after it says nothing.
  const [done, setDone] = useState<{ said: string; row: string }>();
  // Another row, or the same one read again after a write: its values, and nothing pending.
  const [shown, setShown] = useState(row);
  // Each draft set from outside the fields (another row, the row read again, the changes undone):
  // the JSON being typed starts again from it.
  const [drafts, setDrafts] = useState(0);
  if (row !== shown) {
    setShown(row);
    setDraft({ ...row });
    setDrafts(drafts + 1);
    setFailure(undefined);
  }
  const values = valuesOf(draft, row);
  const changed = Object.keys(values).length > 0;

  // Another row, or a new one: the focus on its title, from which Tab reaches its fields.
  const rowKey = row === undefined ? undefined : keyText(table, row);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [creating, rowKey]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  const save = async () => {
    setFailure(undefined);
    setDone(undefined);
    // Said here, before Postgres refuses it in English: a column the row must give, a number
    // that is none (test of 2026-12-13).
    const missing = creating
      ? table.columns.filter((column) => requiredIn(column) && values[column.name] === undefined)
      : [];
    if (missing.length > 0) {
      const names = missing.map((column) => column.name);
      setFailure(
        names.length === 1
          ? `Il manque ${names[0]}, obligatoire.`
          : `Il manque ${names.slice(0, -1).join(", ")} et ${names.at(-1)}, obligatoires.`,
      );
      return;
    }
    const wrong = table.columns.filter(
      (column) => numberProblem(column, values[column.name]) !== undefined,
    );
    if (wrong.length > 0) {
      setFailure(
        `${wrong.map((column) => column.name).join(", ")} : ${wrong.length === 1 ? "pas un nombre" : "pas des nombres"}.`,
      );
      return;
    }
    const sent = Object.fromEntries(
      Object.entries(values).map(([name, value]) => {
        const kind = numberKindOf(table.columns.find((column) => column.name === name)?.type ?? "");
        return [
          name,
          kind && typeof value === "string" && value.trim() !== "" ? numberOf(value, kind) : value,
        ];
      }),
    );
    setSending(true);
    try {
      const written = await onSave(sent);
      setDone({
        said: creating ? "Ligne ajoutée." : "Ligne enregistrée.",
        row: keyText(table, written),
      });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  const title = creating ? `Nouvelle ligne de ${table.name}` : `Ligne ${keySaid(table, row!)}`;
  return (
    <section
      aria-labelledby="data-row-panel"
      className="fixed top-(--header-h) right-0 bottom-0 z-20 flex w-[min(var(--pane-w,26rem),calc(100vw-2rem))] flex-col border-l bg-card pr-(--safe-right) pb-(--safe-bottom) shadow-[-16px_0_40px_-8px_var(--pane-shadow)] [--pane-shadow:var(--edge-shadow)] dark:[--pane-shadow:oklch(0_0_0/0.85)]"
      style={size.width === undefined ? undefined : { width: size.width }}
    >
      <DrawerEdge label="Largeur de la ligne" size={size} />
      <div className="flex items-start gap-2 border-b p-3">
        <h2
          ref={heading}
          id="data-row-panel"
          tabIndex={-1}
          className="min-w-0 flex-1 truncate font-mono text-sm font-semibold outline-none"
          title={title}
        >
          {title}
        </h2>
        <IconButton size="icon-sm" label="Fermer" onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <Segmented
          size="sm"
          label="Vue de la ligne"
          value={opened.side}
          options={SIDES}
          onChange={onSide}
        />
        {!creating && writable && (
          <Button variant="ghost" size="sm" className="text-destructive" onClick={onDelete}>
            <Trash2 aria-hidden /> Supprimer
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3" data-scroll="">
        {opened.side === "form" ? (
          table.columns.map((column) => (
            <ColumnField
              key={column.name}
              ids={ids}
              column={column}
              relation={relationOf(tables, table, column.name)}
              said={said(column)}
              value={draft[column.name]}
              creating={creating}
              readOnly={!writable}
              onChange={(value) => {
                setDone(undefined);
                setDraft((previous) => {
                  const next = { ...previous };
                  if (value === undefined) delete next[column.name];
                  else next[column.name] = value;
                  return next;
                });
              }}
            />
          ))
        ) : (
          <JsonSide
            key={drafts}
            draft={draft}
            writable={writable}
            onChange={(next) => {
              setDone(undefined);
              setDraft(next);
            }}
          />
        )}
      </div>
      {writable && (
        <div className="flex flex-col gap-2 border-t p-3">
          {failure !== undefined && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <p role="status" className="text-sm text-muted-foreground empty:hidden">
            {done !== undefined && done.row === rowKey ? done.said : undefined}
          </p>
          <div className="flex justify-end gap-2">
            {!creating && changed && (
              <Button
                variant="ghost"
                disabled={sending}
                onClick={() => {
                  setDraft({ ...row });
                  setDrafts(drafts + 1);
                }}
              >
                Annuler les changements
              </Button>
            )}
            <Button disabled={sending || (!creating && !changed)} onClick={() => void save()}>
              {sending ? "Envoi…" : creating ? "Ajouter la ligne" : "Enregistrer"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
