import {
  type FieldEdit,
  type FieldKind,
  fieldKindOf,
  type SchemaField,
  type SchemaShape,
} from "@repo/element-index";
import { Check, Plus, Trash2, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type AddRule, CodeRules, type EditRule } from "#src/components/code-rules";
import {
  type Constrain,
  ConstraintsButton,
  constrainable,
} from "#src/components/field-constraints";
import { DocumentationButton, documented } from "#src/components/field-documentation";
import {
  useCommit,
  usePendingChoice,
  useSelectChoice,
} from "#src/components/organigram/part-settings";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { i18n } from "#src/i18n/i18n";
import { wordsOf as wordsByKey } from "#src/i18n/words";
import { formatCount } from "#src/lib/format";
import { wordsOf } from "#src/lib/type-words";
import { cn } from "#src/lib/utils";

// The fields of a schema as a table (G3 of the big test: one system wherever there are fields):
// each field's type, whether it is a list (« Tableau ») or may be left out, and its constraints as
// chips, as element-index reads them from its zod. Where the file is written, each field is
// renamed, typed, made a list or optional, and taken off in its row, and the button after its
// chips opens the popover « Contraintes · <champ> », which writes them (field-constraints.tsx);
// the last one, « Documentation · <champ> », its `.describe` (field-documentation.tsx). Under
// the table, the rules in code on all the fields, « Contraintes sur l'ensemble » (code-rules.tsx).
// « Ajouter un champ » adds one, and the « + » beside the type of an object adds one to it, under
// its path. Each change is written in its zod by element-index's writer.

/** Writes an edit of a field in its file: why it could not, or nothing. */
export type EditField = (edit: FieldEdit) => Promise<string | undefined>;

/** Adds a field of that name to the schema: why it could not, or nothing. */
export type AddField = (name: string) => Promise<string | undefined>;

/** The formats of a text, in the words of the popover's « Format ». */
const FORMATS: Record<string, string> = wordsByKey(
  ["email", "url", "uuid", "date", "datetime", "ip"] as const,
  (format) => i18n.t(`fields:formats.${format}`),
);

/**
 * The type of a field in words, those of the one list of types: « texte », « uuid »,
 * « liste · 3 valeurs »; none for a schema in code.
 */
export function typeWords(field: SchemaField) {
  const kind = fieldKindOf(field);
  if (kind === undefined) return undefined;
  if (kind === "enum" && field.values) {
    return i18n.t("fields:chips.list", { count: field.values.length });
  }
  return wordsOf(kind);
}

/** A constraint as a chip: its words, and the code it stands for when the words do not say it. */
export interface Chip {
  label: string;
  title?: string;
}

/** « 3–80 car. », « 2 éléments min. »: a range, or the one bound there is. */
export function range(
  min: number | undefined,
  max: number | undefined,
  unit: "characters" | "items",
) {
  if (min !== undefined && max !== undefined) {
    return min === max
      ? i18n.t(`fields:chips.${unit}.exactly`, { count: min })
      : i18n.t(`fields:chips.${unit}.between`, { min, max });
  }
  if (min !== undefined) return i18n.t(`fields:chips.${unit}.atLeast`, { count: min });
  if (max !== undefined) return i18n.t(`fields:chips.${unit}.atMost`, { count: max });
  return undefined;
}

/**
 * The constraints of a field as chips, in the order of the popover: its format, its bounds, whole
 * or a multiple, its pattern, how many elements its list holds, its default, then its rules in
 * code.
 */
export function chipsOf(field: SchemaField): Chip[] {
  const chips: Chip[] = [];
  // The format of a day, an uuid, a moment is its type.
  if (field.format && fieldKindOf(field) === "text") {
    chips.push({ label: FORMATS[field.format] ?? field.format });
  }
  if (field.type === "text") {
    const length = range(field.min?.value, field.max?.value, "characters");
    if (length) chips.push({ label: length });
  } else {
    if (field.min) {
      chips.push({ label: `${field.min.exclusive ? ">" : "≥"} ${formatCount(field.min.value)}` });
    }
    if (field.max) {
      chips.push({ label: `${field.max.exclusive ? "<" : "≤"} ${formatCount(field.max.value)}` });
    }
  }
  // A date's bounds, included as a number's are.
  if (field.after !== undefined) chips.push({ label: `≥ ${field.after}` });
  if (field.before !== undefined) chips.push({ label: `≤ ${field.before}` });
  if (field.multipleOf !== undefined) {
    chips.push({ label: i18n.t("fields:chips.multipleOf", { value: field.multipleOf }) });
  }
  if (field.pattern) chips.push({ label: i18n.t("fields:chips.pattern"), title: field.pattern });
  const items = range(field.items?.min, field.items?.max, "items");
  if (items) chips.push({ label: items });
  if (field.items?.unique) chips.push({ label: i18n.t("fields:chips.unique") });
  if (field.defaultCode !== undefined) {
    chips.push({
      label: i18n.t("fields:chips.default", { code: field.defaultCode }),
      title: field.defaultCode,
    });
  }
  for (const rule of field.rules ?? []) {
    chips.push({ label: i18n.t("fields:chips.code", { name: rule.name }), title: rule.code });
  }
  return chips;
}

/** The constraints as a list: none drawn when there is none. */
export function Chips({ chips }: { chips: readonly Chip[] }) {
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1">
      {chips.map((chip, index) => (
        <li
          // oxlint-disable-next-line react/no-array-index-key -- two rules may share a method
          key={index}
          title={chip.title}
          className="inline-flex h-5 max-w-56 items-center truncate rounded-md border bg-muted px-1.5 font-mono text-[11px] text-foreground/85"
        >
          {chip.label}
        </li>
      ))}
    </ul>
  );
}

function YesNo({ yes }: { yes: boolean | undefined }) {
  const { t } = useTranslation("fields");
  return yes ? <span>{t("yes")}</span> : <span className="text-muted-foreground">{t("no")}</span>;
}

/** The types a row gives a field, in the order of the one list of types. */
const KINDS: readonly FieldKind[] = [
  "text",
  "int",
  "number",
  "boolean",
  "uuid",
  "date",
  "datetime",
  "enum",
  "object",
];

/** The type of a field its row changes: none for one in code, which keeps its zod. */
const kindOf = (field: SchemaField): FieldKind | undefined => fieldKindOf(field);

/** The path the fields of an object have, as the reader writes it: `address`, `items[]`. */
const pathIn = (field: SchemaField) =>
  `${field.parent === undefined ? "" : `${field.parent}.`}${field.name}${field.array ? "[]" : ""}`;

/** A type in the words of the menu: a list of values with its count once it has values. */
function kindWords(kind: FieldKind, field: SchemaField) {
  if (kind !== "enum") return wordsOf(kind);
  return field.type === "enum" && field.values ? (typeWords(field) ?? "") : wordsOf("enum");
}

/**
 * The name a new field takes: `field`, numbered from 2 when the schema, or the object it goes in
 * (`parent`), has it (P7).
 */
function freeName(shape: SchemaShape, parent?: string) {
  const taken = new Set(
    shape.fields.filter((field) => field.parent === parent).map((field) => field.name),
  );
  for (let number = 1; ; number++) {
    const name = number === 1 ? "field" : `field${number}`;
    if (!taken.has(name)) return name;
  }
}

// Padded as shadcn's tables are: its seven columns fit the editor of a 1280 px screen.
const head = "px-2 py-1.5 font-medium whitespace-nowrap";
const cell = "px-2 py-1.5 align-top text-xs";

/** A field as it is read: its name, its type, its list, whether it may be left out, its chips. */
function ReadRow({
  field,
  disabled,
  onConstrain,
  onRule,
  documentation,
}: {
  field: SchemaField;
  disabled: boolean;
  onConstrain?: Constrain | undefined;
  onRule?: EditRule | undefined;
  /** The table has a column of documentation: some field has some. */
  documentation: boolean;
}) {
  const type = typeWords(field);
  // The fields of an object follow it, under its path: `items[].product_id`.
  const path = field.parent === undefined ? "" : `${field.parent}.`;
  return (
    <tr className="border-t">
      <th scope="row" className={cn(cell, "text-left font-mono font-normal whitespace-nowrap")}>
        {path && <span className="text-muted-foreground">{path}</span>}
        {field.name}
      </th>
      <td className={cn(cell, "whitespace-nowrap")}>
        <TypeWords field={field} type={type} />
      </td>
      <td className={cell}>
        <YesNo yes={field.array} />
      </td>
      <td className={cell}>
        <YesNo yes={field.optional} />
      </td>
      <ConstraintsCell
        field={field}
        disabled={disabled}
        onConstrain={onConstrain}
        onRule={onRule}
      />
      {documentation && (
        <td className={cn(cell, "px-1")}>
          {documented(field) && <DocumentationButton field={field} disabled={disabled} />}
        </td>
      )}
    </tr>
  );
}

/** The type of a field as words; the zod of one the reader does not read. */
function TypeWords({ field, type }: { field: SchemaField; type: string | undefined }) {
  return (
    type ?? (
      // What the reader does not read: its zod says what it is.
      <code title={field.code} className="block max-w-36 truncate font-mono text-muted-foreground">
        {field.code}
      </code>
    )
  );
}

function ConstraintsCell({
  field,
  disabled,
  onConstrain,
  onRule,
  edited = false,
}: {
  field: SchemaField;
  disabled: boolean;
  onConstrain?: Constrain | undefined;
  onRule?: EditRule | undefined;
  /** In a row that changes its field: as high as its controls, centred on them. */
  edited?: boolean;
}) {
  return (
    <td className={cell}>
      <div className={cn("flex gap-1", edited ? "min-h-7 items-center" : "items-start")}>
        <Chips chips={chipsOf(field)} />
        {onConstrain && constrainable(field, onRule !== undefined) && (
          <ConstraintsButton
            field={field}
            disabled={disabled}
            onConstrain={onConstrain}
            onRule={onRule}
          />
        )}
      </div>
    </td>
  );
}

/** A checkbox of a row, written when it changes: « Tableau », « Facultatif ». */
function RowCheckbox({
  label,
  checked,
  disabled,
  described,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  described: string | undefined;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex h-7 items-center">
      <Checkbox
        aria-label={label}
        checked={checked}
        disabled={disabled}
        aria-describedby={described}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}

/**
 * A field its row changes: its name (written when left or on Entrée, Échap puts it back), its
 * type, its list and whether it may be left out (written when chosen), its constraints and its
 * documentation in their popovers, its removal. A list of values takes its first value before it is written. What its
 * zod refuses is said under the row.
 */
function EditRow({
  field,
  number,
  disabled,
  focus,
  onFocused,
  onEdit,
  onAddIn,
  onConstrain,
  onRule,
}: {
  field: SchemaField;
  /** Its place in the table, from 1: what names its name field. */
  number: number;
  disabled: boolean;
  /** Just added: its name field takes the focus, its name chosen, to be typed over. */
  focus: boolean;
  onFocused: () => void;
  onEdit: EditField;
  /** For an object: adds a field to it, why it could not, or nothing. */
  onAddIn?: (() => Promise<string | undefined>) | undefined;
  onConstrain?: Constrain | undefined;
  onRule?: EditRule | undefined;
}) {
  const { t } = useTranslation("fields");
  const id = useId();
  const errorId = `${id}-error`;
  const path = field.parent === undefined ? "" : `${field.parent}.`;
  const name = `${path}${field.name}`;
  const where = { at: field.at.from, code: field.code };

  const [draft, setDraft] = useState(field.name);
  const naming = useCommit<string>({
    current: field.name,
    disabled,
    onCommit: (next) => onEdit({ kind: "field-name", ...where, name: next }),
    onSync: () => setDraft(field.name),
  });
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focus) return;
    nameInput.current?.focus();
    nameInput.current?.select();
    onFocused();
  }, [focus, onFocused]);

  const kind = kindOf(field);
  // A list of values chosen: its first value is asked before anything is written.
  const [asking, setAsking] = useState(false);
  if (asking && kind === "enum") setAsking(false);
  const typing = usePendingChoice<string>(asking ? "enum" : (kind ?? ""), (next) =>
    onEdit({ kind: "field-type", ...where, type: next as FieldKind }),
  );
  // Moved to with the keys of the closed list, not written yet.
  const [browsed, setBrowsed] = useState<string>();
  const select = useSelectChoice((next, written) => {
    if (!written) {
      setBrowsed(next);
      return;
    }
    setBrowsed(undefined);
    if (next === "enum" && kind !== "enum") {
      setAsking(true);
      return;
    }
    setAsking(false);
    if (next !== kind) typing.choose(next);
  });
  const [first, setFirst] = useState("");
  const [firstError, setFirstError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const stopAsking = () => {
    setAsking(false);
    setFirst("");
    setFirstError(undefined);
  };
  const createList = async (event: FormEvent) => {
    event.preventDefault();
    const value = first.trim();
    if (value === "" || creating) return;
    setCreating(true);
    const why = await onEdit({ kind: "field-type", ...where, type: "enum", values: [value] });
    setCreating(false);
    setFirstError(why);
    if (why === undefined) setFirst("");
  };

  const listing = usePendingChoice(field.array === true, (array) =>
    onEdit({ kind: "field-array", ...where, array }),
  );
  const leaving = usePendingChoice(field.optional === true, (optional) =>
    onEdit({ kind: "field-optional", ...where, optional }),
  );

  const [addingIn, setAddingIn] = useState(false);
  const [addInError, setAddInError] = useState<string>();
  const addIn = async () => {
    if (!onAddIn) return;
    setAddingIn(true);
    const why = await onAddIn();
    setAddingIn(false);
    setAddInError(why);
  };

  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const remove = async () => {
    setRemoving(true);
    const why = await onEdit({ kind: "field-remove", ...where });
    setRemoving(false);
    setRemoveError(why);
  };

  const error =
    naming.error ??
    typing.error ??
    firstError ??
    addInError ??
    listing.error ??
    leaving.error ??
    removeError;
  const described = (own: string | undefined) => (own ? errorId : undefined);
  // The reader does not tell a field in code a list, nor one that may be left out.
  const inCode = field.type === "code";
  return (
    <>
      <tr className={cn("border-t", error && "[&>*]:pb-0.5")}>
        <th scope="row" className={cn(cell, "text-left font-normal whitespace-nowrap")}>
          {/* As wide in each row: the path of a field of an object takes from its name field. */}
          <span className="flex w-40 items-center gap-0.5">
            {path && (
              <span
                title={path}
                className="max-w-20 shrink-0 truncate font-mono text-muted-foreground"
              >
                {path}
              </span>
            )}
            <Input
              ref={nameInput}
              variant="inline"
              aria-label={t("field.name", { number })}
              value={draft}
              disabled={disabled}
              {...naming.fieldProps(id, false)}
              className="h-7 min-w-0 flex-1 font-mono text-xs md:text-xs"
              onChange={(event) => {
                setDraft(event.target.value);
                naming.setError(undefined);
              }}
              onBlur={() => naming.commit(draft.trim(), draft.trim())}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  naming.commit(draft.trim(), draft.trim());
                } else if (event.key === "Escape" && draft !== field.name) {
                  event.preventDefault();
                  event.stopPropagation();
                  naming.putBack();
                }
              }}
            />
          </span>
        </th>
        <td className={cn(cell, "whitespace-nowrap")}>
          {kind === undefined ? (
            <div className="flex min-h-7 items-center">
              <TypeWords field={field} type={typeWords(field)} />
            </div>
          ) : (
            <div className="flex w-36 flex-col gap-1">
              <div className="flex items-center gap-1">
                <Select
                  variant="inline"
                  aria-label={t("field.type", { name })}
                  value={browsed ?? typing.choice}
                  disabled={disabled}
                  aria-describedby={described(typing.error)}
                  wrapperClassName="min-w-0"
                  className="h-7 text-xs md:text-xs"
                  {...select}
                >
                  {KINDS.map((each) => (
                    <option key={each} value={each}>
                      {kindWords(each, field)}
                    </option>
                  ))}
                </Select>
                {/* Beside « objet »: its fields follow its row, under its path. */}
                {onAddIn && (
                  <IconButton
                    label={t("field.addTo", { name })}
                    className="size-6 shrink-0"
                    disabled={disabled || addingIn}
                    aria-describedby={described(addInError)}
                    onClick={() => void addIn()}
                  >
                    <Plus className="size-3.5" />
                  </IconButton>
                )}
              </div>
              {asking && (
                <form onSubmit={createList} className="flex items-center gap-1">
                  <Input
                    // oxlint-disable-next-line jsx-a11y/no-autofocus -- just asked for, by a choice
                    autoFocus
                    aria-label={t("field.firstValue", { name })}
                    placeholder={t("value")}
                    value={first}
                    disabled={disabled}
                    aria-describedby={described(firstError)}
                    aria-invalid={firstError ? true : undefined}
                    className="h-7 min-w-0 flex-1 px-2 font-mono text-xs md:text-xs"
                    onChange={(event) => {
                      setFirst(event.target.value);
                      setFirstError(undefined);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        stopAsking();
                      }
                    }}
                  />
                  <IconButton
                    type="submit"
                    label={t("field.createList")}
                    variant="outline"
                    size="icon-sm"
                    disabled={disabled || creating || first.trim() === ""}
                  >
                    <Check />
                  </IconButton>
                  <IconButton label={t("field.cancelList")} size="icon-sm" onClick={stopAsking}>
                    <X />
                  </IconButton>
                </form>
              )}
            </div>
          )}
        </td>
        <td className={cell}>
          {inCode ? (
            <div className="flex h-7 items-center">
              <YesNo yes={field.array} />
            </div>
          ) : (
            <RowCheckbox
              label={t("field.array", { name })}
              checked={listing.choice}
              disabled={disabled}
              described={described(listing.error)}
              onChange={listing.choose}
            />
          )}
        </td>
        <td className={cell}>
          {inCode ? (
            <div className="flex h-7 items-center">
              <YesNo yes={field.optional} />
            </div>
          ) : (
            <RowCheckbox
              label={t("field.optional", { name })}
              checked={leaving.choice}
              disabled={disabled}
              described={described(leaving.error)}
              onChange={leaving.choose}
            />
          )}
        </td>
        <ConstraintsCell
          field={field}
          disabled={disabled}
          onConstrain={onConstrain}
          onRule={onRule}
          edited
        />
        <td className={cn(cell, "px-1")}>
          <div className="flex h-7 items-center">
            <DocumentationButton
              field={field}
              disabled={disabled}
              onDescribe={(description) =>
                onEdit({ kind: "field-describe", ...where, description })
              }
            />
          </div>
        </td>
        <td className={cn(cell, "px-1")}>
          <div className="flex h-7 items-center">
            <IconButton
              label={t("field.remove", { name })}
              className="size-6"
              disabled={disabled || removing}
              aria-describedby={described(removeError)}
              onClick={() => void remove()}
            >
              <Trash2 className="size-3.5" />
            </IconButton>
          </div>
        </td>
      </tr>
      {error && (
        <tr>
          <td colSpan={7} className="px-2 pb-1.5">
            <FieldError id={errorId} className="text-xs">
              {error}
            </FieldError>
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * The fields of a schema (G3): Champ, Type, Tableau, Facultatif, Contraintes, then the button of
 * each one's documentation. The rules on all of them follow, as « Contraintes sur l'ensemble ».
 * With `onEdit`, each row changes its field and its documentation, and with `onAdd`, « Ajouter un
 * champ » adds one; with `onConstrain`, the constraints of a field change in its popover. With
 * `onRule`, the rules in code change, a field's in its popover, and with `onAddRule`, one is added
 * on all the fields. Read only without them: the documentation of those that have one, in a column
 * there only then.
 */
export function FieldTable({
  shape,
  label,
  onConstrain,
  onEdit,
  onAdd,
  onRule,
  onAddRule,
  disabled = false,
}: {
  shape: SchemaShape;
  label: string;
  onConstrain?: Constrain | undefined;
  onEdit?: EditField | undefined;
  onAdd?: AddField | undefined;
  onRule?: EditRule | undefined;
  onAddRule?: AddRule | undefined;
  /** Nothing is written now: the file is read only, or a merge is on its way. */
  disabled?: boolean;
}) {
  const { t } = useTranslation("fields");
  // The field just added, by the object it is in and its name, until its name field has the focus.
  const [added, setAdded] = useState<{ parent?: string | undefined; name: string }>();
  const focused = useCallback(() => setAdded(undefined), []);
  // A field added to an object of the schema, named as a new one is, under its path.
  const addIn = async (edit: EditField, object: SchemaField) => {
    const parent = pathIn(object);
    const name = freeName(shape, parent);
    const why = await edit({ kind: "field-add-in", at: object.at.from, code: object.code, name });
    if (why === undefined) setAdded({ parent, name });
    return why;
  };
  const documentation = onEdit !== undefined || shape.fields.some(documented);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string>();
  const add = async () => {
    if (!onAdd) return;
    const name = freeName(shape);
    setAdding(true);
    const why = await onAdd(name);
    setAdding(false);
    setAddError(why);
    if (why === undefined) setAdded({ name });
  };
  return (
    <>
      {shape.fields.length > 0 && (
        <div className="overflow-x-auto rounded-lg border">
          <table aria-label={label} className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className={head}>
                  {t("heads.field")}
                </th>
                <th scope="col" className={head}>
                  {t("heads.type")}
                </th>
                <th scope="col" className={head}>
                  {t("heads.array")}
                </th>
                <th scope="col" className={head}>
                  {t("heads.optional")}
                </th>
                {/* The rest of the width: its chips wrap there, the other columns as wide as they read. */}
                <th scope="col" className={cn(head, "w-full")}>
                  {t("heads.constraints")}
                </th>
                {documentation && (
                  <th scope="col" className="px-1">
                    <span className="sr-only">{t("heads.documentation")}</span>
                  </th>
                )}
                {onEdit && (
                  <th scope="col" className="px-1">
                    <span className="sr-only">{t("heads.remove")}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {shape.fields.map((field, index) =>
                onEdit ? (
                  <EditRow
                    // A row stays the row of its place while its field is renamed: the focus stays
                    // in its name field. Another field there, its row is put back to it.
                    // oxlint-disable-next-line react/no-array-index-key -- see above
                    key={index}
                    field={field}
                    number={index + 1}
                    disabled={disabled}
                    focus={
                      added !== undefined &&
                      field.parent === added.parent &&
                      field.name === added.name
                    }
                    onFocused={focused}
                    onEdit={onEdit}
                    onAddIn={field.type === "object" ? () => addIn(onEdit, field) : undefined}
                    onConstrain={onConstrain}
                    onRule={onRule}
                  />
                ) : (
                  <ReadRow
                    key={`${field.parent ?? ""}.${field.name}`}
                    field={field}
                    disabled={disabled}
                    onConstrain={onConstrain}
                    onRule={onRule}
                    documentation={documentation}
                  />
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
      {shape.fields.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("field.none")}</p>
      )}
      {onAdd && (
        <div className="flex flex-col gap-1">
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={disabled || adding}
            onClick={() => void add()}
          >
            <Plus aria-hidden /> {t("field.add")}
          </Button>
          <FieldError className="text-xs">{addError}</FieldError>
        </div>
      )}
      <CodeRules
        label={
          shape.rules ? t("rules.onAllCounted", { count: shape.rules.length }) : t("rules.onAll")
        }
        addLabel={t("rules.addOnAll")}
        newLabel={t("rules.newOnAll")}
        rules={shape.rules}
        disabled={disabled}
        onRule={onRule}
        onAdd={onAddRule}
      />
    </>
  );
}
