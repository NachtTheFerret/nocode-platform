import { NEW_FIELD_TYPES, type NewFieldType } from "@repo/element-index";
import { Plus, X } from "lucide-react";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
} from "react";

import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";

// The fields a new element starts with (V3-nouvel-element): the payload of an event, the columns
// of a table. A name and a type each, added and removed, the focus following.

const TYPES = Object.keys(NEW_FIELD_TYPES) as NewFieldType[];

/** The types in words, as the tables of fields say them elsewhere: « texte », not `string`. */
const TYPE_WORDS: Record<NewFieldType, string> = {
  string: "texte",
  int: "entier",
  number: "nombre",
  boolean: "booléen",
  uuid: "uuid",
  datetime: "date et heure",
};

export interface FieldRow {
  /** Kept as rows come and go: React keys them by it. */
  id: number;
  name: string;
  type: NewFieldType;
}

/** What the rows are called: « Nom du champ 2 de la charge utile », « Retirer le champ parcels ». */
export interface FieldWords {
  title: string;
  /** The name of the row at a place, from 1. */
  name: (place: number) => string;
  /** Its type, by its name, or its place while it has none. */
  type: (row: string) => string;
  remove: (row: string) => string;
  add: string;
}

export function FieldRows({
  words,
  rows,
  onRowsChange,
  before,
  after,
  onAdd,
}: {
  words: FieldWords;
  rows: FieldRow[];
  onRowsChange: Dispatch<SetStateAction<FieldRow[]>>;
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

  const change = (id: number, change: Partial<FieldRow>) =>
    onRowsChange((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));

  useEffect(() => {
    const at = focusTo.current;
    if (at === undefined) return;
    focusTo.current = undefined;
    const inputs = box.current?.querySelectorAll<HTMLInputElement>("input");
    const next = inputs?.[Math.min(at, inputs.length - 1)];
    if (next) next.focus();
    else box.current?.querySelector<HTMLButtonElement>("[data-add]")?.focus();
  }, [rows]);

  // The name of the new row, to type at once.
  const addRow = () => {
    nextRow.current += 1;
    focusTo.current = rows.length;
    onRowsChange((current) => [...current, { id: nextRow.current, name: "", type: "string" }]);
    onAdd?.();
  };

  // The focus where the row was.
  const removeRow = (at: number) => {
    focusTo.current = at;
    onRowsChange((current) => current.filter((_, index) => index !== at));
  };

  return (
    <div ref={box} role="group" aria-labelledby={titleId} className="flex flex-col gap-2">
      <span id={titleId} className="text-sm font-medium">
        {words.title}
      </span>
      {before}
      {rows.map((row, at) => (
        <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_9rem_auto] gap-2">
          <Input
            value={row.name}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            aria-label={words.name(at + 1)}
            placeholder="commande_id"
            onChange={(changed) => change(row.id, { name: changed.target.value })}
          />
          <Select
            value={row.type}
            aria-label={words.type(row.name.trim() || String(at + 1))}
            onChange={(changed) => change(row.id, { type: changed.target.value as NewFieldType })}
          >
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {TYPE_WORDS[type]}
              </option>
            ))}
          </Select>
          <IconButton
            type="button"
            label={words.remove(row.name.trim() || String(at + 1))}
            onClick={() => removeRow(at)}
          >
            <X aria-hidden />
          </IconButton>
        </div>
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
        <Plus aria-hidden /> {words.add}
      </Button>
    </div>
  );
}
