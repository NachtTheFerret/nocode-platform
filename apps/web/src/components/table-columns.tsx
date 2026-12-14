import {
  NEW_COLUMN_TYPES,
  type NewColumn,
  type NewColumnType,
  type TableReference,
} from "@repo/element-index";
import { Plus, X } from "lucide-react";
import {
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";

// The columns of a new table (V3-nouvel-element): a name and a type each, whether a row may leave
// it empty, and what its type needs besides: the values of a list of choices, the table a relation
// points at, a default where a value is picked (gardening test of 2026-12-14, J1, J2 and J4).

/** The types in words, as the tables of fields say them elsewhere: « texte », not `string`. */
const TYPE_WORDS: Record<NewColumnType, string> = {
  string: "texte",
  int: "entier",
  decimal: "décimal",
  number: "nombre approché",
  boolean: "booléen",
  uuid: "uuid",
  date: "date",
  datetime: "date et heure",
  enum: "liste de choix",
  relation: "relation",
};

/** Said under a type whose name does not tell enough: what its values are. */
const TYPE_NOTES: Partial<Record<NewColumnType, string>> = {
  decimal: "Exact, deux chiffres après la virgule : pour des montants.",
  number: "Approché : 0,1 + 0,2 n'y fait pas 0,3. Pour un montant, prenez « décimal ».",
  date: "Un jour, sans heure.",
};

export interface ColumnRow {
  /** Kept as rows come and go: React keys them by it. */
  id: number;
  name: string;
  type: NewColumnType;
  optional: boolean;
  /** Its default: none, `true` or `false` for a boolean, a value for a list of choices. */
  default: string;
  /** The values of a list of choices. */
  values: string[];
  /** The name of the table a relation points at, none while it is not chosen. */
  references: string;
}

/** A row with nothing typed yet: a required text. */
export const emptyColumnRow = (id: number): ColumnRow => ({
  id,
  name: "",
  type: "string",
  optional: false,
  default: "",
  values: [],
  references: "",
});

/** A column as `createTable` writes it, from its row: what its type does not take left out. */
export function columnOfRow(row: ColumnRow, tables: readonly TableReference[]): NewColumn {
  const column: NewColumn = { name: row.name.trim(), type: row.type };
  if (row.optional) column.optional = true;
  if (row.type === "boolean" && row.default !== "") column.default = row.default === "true";
  if (row.type === "enum") {
    column.values = row.values;
    if (row.default !== "") column.default = row.default;
  }
  if (row.type === "relation") {
    const target = tables.find((table) => table.name === row.references);
    if (target) column.references = target;
  }
  return column;
}

/** The columns between the key of a table and its date: added, changed and removed. */
export function ColumnRows({
  rows,
  tables,
  onRowsChange,
  before,
  after,
  onAdd,
}: {
  rows: ColumnRow[];
  /** The tables a relation can point at. */
  tables: readonly TableReference[];
  onRowsChange: Dispatch<SetStateAction<ColumnRow[]>>;
  /** A row was added, its name still to type. */
  onAdd?: () => void;
  /** Rows that are not typed, drawn before and after those that are: a table's key. */
  before?: ReactNode;
  after?: ReactNode;
}) {
  const titleId = useId();
  const nextRow = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  // Where the focus goes once the rows are drawn again: the name of a row, or the button that
  // adds one when none is left.
  const focusTo = useRef<number>(undefined);

  const change = (id: number, change: Partial<ColumnRow>) =>
    onRowsChange((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));

  useEffect(() => {
    const at = focusTo.current;
    if (at === undefined) return;
    focusTo.current = undefined;
    const names = box.current?.querySelectorAll<HTMLInputElement>("[data-column-name]");
    const next = names?.[Math.min(at, names.length - 1)];
    if (next) next.focus();
    else box.current?.querySelector<HTMLButtonElement>("[data-add]")?.focus();
  }, [rows]);

  const addRow = () => {
    nextRow.current += 1;
    focusTo.current = rows.length;
    onRowsChange((current) => [...current, emptyColumnRow(nextRow.current)]);
    onAdd?.();
  };

  const removeRow = (at: number) => {
    focusTo.current = at;
    onRowsChange((current) => current.filter((_, index) => index !== at));
  };

  return (
    <div ref={box} role="group" aria-labelledby={titleId} className="flex flex-col gap-2">
      <span id={titleId} className="text-sm font-medium">
        Colonnes
      </span>
      {before}
      {rows.map((row, at) => (
        <ColumnRowFields
          key={row.id}
          row={row}
          // Said by its name, or its place while it has none.
          said={row.name.trim() || String(at + 1)}
          place={at + 1}
          tables={tables}
          onChange={(changed) => change(row.id, changed)}
          onRemove={() => removeRow(at)}
        />
      ))}
      {after}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-add
        className="self-start"
        onClick={addRow}
      >
        <Plus aria-hidden /> Ajouter une colonne
      </Button>
    </div>
  );
}

/**
 * The width of each part of a row: its name, its type, « Facultatif », its removal. On one line:
 * the editor, where the dialog opens, takes 1 024 pixels at least.
 */
export const COLUMN_GRID = "grid grid-cols-[minmax(0,1fr)_10rem_6.5rem_auto] items-center gap-2";

/** A column of a new table, or one added to a table: its name, type, « Facultatif », options. */
export function ColumnRowFields({
  row,
  said,
  place,
  tables,
  onChange,
  onRemove,
}: {
  row: ColumnRow;
  said: string;
  place: number;
  tables: readonly TableReference[];
  onChange: (change: Partial<ColumnRow>) => void;
  onRemove: () => void;
}) {
  const note = TYPE_NOTES[row.type];
  const hasOptions = note !== undefined || ["boolean", "enum", "relation"].includes(row.type);
  return (
    <div className="flex flex-col gap-1.5">
      <div className={COLUMN_GRID}>
        <Input
          data-column-name
          value={row.name}
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
          aria-label={`Nom de la colonne ${place}`}
          placeholder="commande_id"
          onChange={(changed) => onChange({ name: changed.target.value })}
        />
        <Select
          value={row.type}
          aria-label={`Type de la colonne ${said}`}
          onChange={(changed) => onChange({ type: changed.target.value as NewColumnType })}
        >
          {NEW_COLUMN_TYPES.map((type) => (
            <option key={type} value={type}>
              {TYPE_WORDS[type]}
            </option>
          ))}
        </Select>
        {/* Seen on every row: a column is required unless it is said optional (J2). */}
        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={row.optional}
            onChange={(changed) => onChange({ optional: changed.target.checked })}
            className="size-4 shrink-0 accent-primary"
          />
          Facultatif<span className="sr-only"> : {said}</span>
        </label>
        <IconButton type="button" label={`Retirer la colonne ${said}`} onClick={onRemove}>
          <X aria-hidden />
        </IconButton>
      </div>
      {hasOptions && (
        <div className="flex flex-col gap-1.5 border-l-2 pl-3 text-xs text-muted-foreground">
          {note && <p>{note}</p>}
          {row.type === "boolean" && (
            <DefaultChoice
              said={said}
              value={row.default}
              choices={[
                ["true", "Oui"],
                ["false", "Non"],
              ]}
              onChange={(value) => onChange({ default: value })}
            />
          )}
          {row.type === "enum" && (
            <>
              <ChoiceValues
                said={said}
                values={row.values}
                onChange={(values) =>
                  onChange({
                    values,
                    // A default no longer among the values goes with it.
                    ...(values.includes(row.default) ? {} : { default: "" }),
                  })
                }
              />
              {row.values.length > 0 && (
                <DefaultChoice
                  said={said}
                  value={row.default}
                  choices={row.values.map((value) => [value, value])}
                  onChange={(value) => onChange({ default: value })}
                />
              )}
            </>
          )}
          {row.type === "relation" &&
            (tables.length === 0 ? (
              <p>Aucune table du projet n'a de clé id vers laquelle pointer.</p>
            ) : (
              <Target
                said={said}
                value={row.references}
                tables={tables}
                onChange={(value) => onChange({ references: value })}
              />
            ))}
        </div>
      )}
    </div>
  );
}

/** What a row takes when it gives no value: none, or one of the choices. */
function DefaultChoice({
  said,
  value,
  choices,
  onChange,
}: {
  said: string;
  value: string;
  choices: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id}>
        Par défaut<span className="sr-only"> pour {said}</span>
      </label>
      <Select
        id={id}
        value={value}
        wrapperClassName="w-48"
        className="text-foreground"
        onChange={(changed) => onChange(changed.target.value)}
      >
        <option value="">Aucune valeur</option>
        {choices.map(([choice, words]) => (
          <option key={choice} value={choice}>
            {words}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** The table a relation points at, by its key id. */
function Target({
  said,
  value,
  tables,
  onChange,
}: {
  said: string;
  value: string;
  tables: readonly TableReference[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id}>
        Vers la table<span className="sr-only"> pour {said}</span>
      </label>
      <Select
        id={id}
        value={value}
        wrapperClassName="w-48"
        className="font-mono text-foreground"
        onChange={(changed) => onChange(changed.target.value)}
      >
        <option value="">Choisir une table</option>
        {tables.map((table) => (
          <option key={table.name} value={table.name}>
            {table.name}
          </option>
        ))}
      </Select>
      {value !== "" && <span>par sa clé id</span>}
    </div>
  );
}

/**
 * The values of a list of choices, typed one by one: Entrée or « + » adds the one typed, each goes
 * by its own button. A value it has already is said, not added twice.
 */
function ChoiceValues({
  said,
  values,
  onChange,
}: {
  said: string;
  values: readonly string[];
  onChange: (values: string[]) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [twice, setTwice] = useState(false);
  const add = () => {
    const value = draft.trim();
    if (value === "") return;
    if (values.includes(value)) {
      setTwice(true);
      return;
    }
    onChange([...values, value]);
    setDraft("");
  };
  // In the form of the dialog: Entrée adds the value, it does not create the table.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    add();
  };
  return (
    <div role="group" aria-label={`Valeurs de ${said}`} className="flex flex-col gap-1.5">
      {values.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {values.map((value) => (
            <li
              key={value}
              className="inline-flex h-6 items-center gap-0.5 rounded-md border bg-muted pr-0.5 pl-1.5 text-[11px] text-foreground"
            >
              {value}
              <IconButton
                type="button"
                label={`Retirer ${value}`}
                className="size-5"
                onClick={() => onChange(values.filter((each) => each !== value))}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-1.5">
        <Input
          aria-label={`Ajouter une valeur à ${said}`}
          placeholder="Ajouter une valeur"
          value={draft}
          aria-describedby={twice ? `${id}-twice` : undefined}
          onChange={(changed) => {
            setDraft(changed.target.value);
            setTwice(false);
          }}
          onKeyDown={onKeyDown}
          className="h-7 w-48 text-xs"
        />
        <IconButton
          type="button"
          label={`Ajouter la valeur à ${said}`}
          variant="outline"
          size="icon-sm"
          disabled={draft.trim() === ""}
          onClick={add}
        >
          <Plus />
        </IconButton>
      </div>
      {twice && (
        <p id={`${id}-twice`} className="text-destructive">
          La liste a déjà cette valeur.
        </p>
      )}
    </div>
  );
}
