import { Autocomplete } from "@base-ui/react/autocomplete";
import type {
  DbCondition,
  DbConditionInput,
  DbConnective,
  DbOperation,
  DbOperator,
  Fields,
  FieldsIn,
  HttpRequest,
  OutlineNode,
  SchemaField,
  ScopeName,
  StepInput,
  StepInputs,
  Value,
  ValueInput,
} from "@repo/element-index";
import { Braces, List, Plus, TriangleAlert, X } from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  ANY_FIELD,
  type Complete,
  type CompleteAt,
  type Place,
  useFieldsOf,
} from "#src/components/organigram/expression-completion";
import { ExpressionField } from "#src/components/organigram/expression-field";
import { DB_CONNECTIVES, DB_SYMBOLS, tableOfStep } from "#src/components/organigram/outline-words";
import {
  ChoiceSelect,
  InCode,
  integer,
  type MakeEdit,
  type PartAt,
  SettingChoice,
  SettingField,
  useCommit,
  useSelectChoice,
  writeFailed,
} from "#src/components/organigram/part-settings";
import { parameterValueType, type ValueType } from "#src/components/organigram/value-types";
import { methodTone } from "#src/components/routes";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { FieldDescription, FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { menuItem } from "#src/components/ui/menu";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { Textarea } from "#src/components/ui/textarea";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { cn } from "#src/lib/utils";

// The values of a part in its drawer (V3-valeur): the condition of an if, what an emission sends,
// what a wait matches, what an HTTP step sends, what a database step reads and writes. Each value is a reference to a name the code has
// there, a fixed value, or an expression; the writer checks it and writes it in the code.

/** A name the code has; the whole input with what each of its fields holds, in words. */
export type OfferedName = ScopeName & { fieldTypes?: Readonly<Record<string, string>> };

/** What the drawer knows of the file around a part, for its values. */
export interface ValuesContext {
  /**
   * The names the code has at an offset of the text the outline was read in; with `call`, the
   * start of the call of a step written as a method, those `run` has there too, to pass (J13).
   */
  namesAt: (offset: number, call?: number) => OfferedName[];
  /** The fields of what starts the workflow, when the index knows them: `input.order_id`. */
  inputFields: readonly string[];
  /** The fields of the event a part emits or waits for, when the index knows them. */
  eventFields: (node: OutlineNode) => readonly string[];
  /** A field of the schema of that event by its name, when the index reads it: its type, its values. */
  eventField?: ((node: OutlineNode, name: string) => SchemaField | undefined) | undefined;
  /** The columns of the table a database step names, when the index knows it. */
  tableColumns: (node: OutlineNode) => readonly string[];
  /** The type of each of those columns, by name: `uuid`. */
  tableTypes?: ((node: OutlineNode) => Readonly<Record<string, string>>) | undefined;
  /** What an insert must give each of those columns, by name, when the index reads it. */
  tableFacts?: ((node: OutlineNode) => Readonly<Record<string, ColumnFacts>>) | undefined;
  /** What a value of a column of that table is, by its name, when the index reads it (P15). */
  columnType?: ((node: OutlineNode, column: string) => ValueType | undefined) | undefined;
  /** The tables a database step can name instead of its own, as the index knows them. */
  tables?: readonly KnownTable[] | undefined;
  /** What TypeScript proposes in an expression, at the first of its places the writer takes. */
  completeAt?: CompleteAt | undefined;
  /** Opens the Code view at a value, at the first of its places the writer takes. */
  showAt?: ShowAt | undefined;
}

/**
 * What an insert must give a column: a value when it is not null and nothing fills it
 * (`required`), nothing when the database or Drizzle fills it (`filled`: a default, a serial).
 */
export interface ColumnFacts {
  required?: true | undefined;
  filled?: true | undefined;
}

/** A table of the project, as a file imports it: `ordersTable` from `@repo/db`. */
export interface KnownTable {
  /** Its own name, in the database: `orders`. */
  name: string;
  local: string;
  from: string;
  columns: readonly string[];
  /** Those that hold a number, which a total adds up (J16); none known when undefined. */
  numbers?: readonly string[];
  /** The file that declares it: what the add menu creates is found by it. */
  path?: string;
}

/** Opens the Code view at a value, given its places as the writer would write it. */
export type ShowAt = (...places: Place[]) => () => void;

/** What the field of a value has of its places in the file. */
type ValuePlaces = Pick<ValuesContext, "completeAt" | "showAt">;

/** What TypeScript proposes in the expression of a value, and the way to it in the Code view. */
const placed = (places: ValuePlaces, ...at: Place[]) => ({
  complete: places.completeAt?.(...at),
  onShowCode: places.showAt?.(...at),
});

type Mode = Value["kind"];
type FixedType = "text" | "number" | "boolean" | "null" | Typed | ListType;

/** How a list given as fixed values is typed: values to check, or one text, one number, per line. */
type ListType = "choices" | "texts" | "numbers";

/**
 * What the list a value gives holds, when the value is one (« est dans »): some of these values,
 * texts or numbers; or none a fixed value says (a Date, a yes or no).
 */
type ListOf = { values: readonly string[] } | "texts" | "numbers" | "none";

/** What a list compared with a column holds, by the type of the column. */
function listOfColumn(column: ValueType | undefined): ListOf {
  if (column?.type === "enum" && column.values && column.values.length > 0) {
    return { values: column.values };
  }
  if (column === undefined || column.type === "text") return "texts";
  return column.type === "number" ? "numbers" : "none";
}

const listTypeOf = (list: Exclude<ListOf, "none">): ListType =>
  typeof list === "string" ? list : "choices";

const LIST_ITEM = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\\\n]*'|-?\d+(?:\.\d+)?`;
const LIST = new RegExp(
  String.raw`^\[\s*(?:(?:${LIST_ITEM})\s*(?:,\s*(?:${LIST_ITEM})\s*)*,?\s*)?\]$`,
);

/** What a list written in full in the code holds: `["paid", "shipped"]`; undefined for another. */
function itemsOf(code: string): (string | number)[] | undefined {
  const list = code.trim();
  if (!LIST.test(list)) return undefined;
  try {
    return [...list.matchAll(new RegExp(LIST_ITEM, "g"))].map(([item]) =>
      item.startsWith("'") ? item.slice(1, -1) : (JSON.parse(item) as string | number),
    );
  } catch {
    // An escape of JavaScript that JSON has not (`\\x41`): left to the expression.
    return undefined;
  }
}

/** The fixed values of a list its control can show, all of them; undefined else. */
function shownItems(value: Value | undefined, list: ListOf | undefined) {
  if (list === undefined || list === "none" || value?.kind !== "expression") return undefined;
  const items = itemsOf(value.code);
  if (items === undefined) return undefined;
  const fits =
    list === "numbers"
      ? (item: string | number) => typeof item === "number"
      : (item: string | number) =>
          typeof item === "string" &&
          // A line of the control is a value: none on several lines, and no empty one.
          (list === "texts" ? item !== "" && !/[\r\n]/.test(item) : list.values.includes(item));
  return items.every(fits) ? items : undefined;
}

/** A list as the drawer writes it. */
const listInput = (items: readonly (string | number)[]): ValueInput => ({
  expression: `[${items.map((item) => JSON.stringify(item)).join(", ")}]`,
});

/** What each way of giving a list asks, under its field. */
function listHint(mode: Mode, list: ListOf): string | undefined {
  if (mode === "reference") return i18n.t("parts:value.hints.listName");
  if (mode === "expression") return i18n.t("parts:value.hints.list");
  if (list === "texts") return i18n.t("parts:value.hints.texts");
  return list === "numbers" ? i18n.t("parts:value.hints.numbers") : undefined;
}

/**
 * A fixed value with a control of its own, as the schema of its field or its column says it (P15):
 * a boolean, one of the values of a list, a text written as a date or a moment, a Date
 * (`z.date()`, a `timestamp` column), written `new Date("…")`.
 */
type Typed = "boolean" | "enum" | "date" | "datetime" | "moment";

/** What the schema of a field says its fixed value is, when that has a control of its own. */
function typedOf(expected: ValueType | undefined): Typed | undefined {
  if (!expected || expected.array) return undefined;
  if (expected.type === "boolean") return "boolean";
  if (expected.type === "enum" && expected.values && expected.values.length > 0) return "enum";
  if (expected.type === "text" && expected.format === "date") return "date";
  if (expected.type === "text" && expected.format === "datetime") return "datetime";
  if (expected.type === "date") return "moment";
  return undefined;
}

/**
 * The type a fixed value still to give starts from: the control of its own, or a number for a
 * field or a column of numbers; none, a text.
 */
const startOf = (expected: ValueType | undefined): FixedType | undefined =>
  typedOf(expected) ?? (expected?.type === "number" && !expected.array ? "number" : undefined);

/**
 * The types offered for a fixed value; that of its field first, when it has a control of its own,
 * in a few words: the list is as wide as the longest.
 */
function fixedTypes(typed: Typed | undefined): { value: FixedType; label: string }[] {
  const own =
    typed === "enum"
      ? [{ value: "enum" as const, label: i18n.t("parts:value.types.enum") }]
      : typed === "date"
        ? [{ value: "date" as const, label: i18n.t("parts:value.types.date") }]
        : typed === "datetime" || typed === "moment"
          ? [{ value: typed, label: i18n.t("parts:value.types.utc") }]
          : [];
  return [
    ...own,
    { value: "text", label: i18n.t("parts:value.types.text") },
    { value: "number", label: i18n.t("parts:value.types.number") },
    { value: "boolean", label: i18n.t("parts:value.types.boolean") },
    { value: "null", label: i18n.t("parts:value.types.null") },
  ];
}

/** A day as `z.iso.date()` takes it, and as a date field gives it. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A moment as `z.iso.datetime()` takes it by default, in UTC: what a field of a date and a time
 * shows of it, its seconds when they are not 0. Another one (an offset, milliseconds) stays a text.
 */
const DATETIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?Z$/;

/** A moment's text as its field shows it: `2026-12-08T09:30`, in UTC. */
function momentField(text: string) {
  const match = DATETIME.exec(text);
  if (!match) return "";
  return match[2] === undefined || match[2] === ":00" ? match[1]! : `${match[1]}${match[2]}`;
}

/** A moment typed in its field, as `z.iso.datetime()` takes it: in UTC, with its seconds. */
const momentText = (typed: string) => (typed.length === 16 ? `${typed}:00Z` : `${typed}Z`);

/** A Date of a moment in UTC, as the drawer writes it: `new Date("2026-12-08T09:30:00Z")`. */
const DATE_OF = /^new Date\(\s*(["'])(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z)\1\s*\)$/;

/** What the field of a moment shows of a Date written so; nothing for another expression. */
const dateField = (code: string) => momentField(DATE_OF.exec(code.trim())?.[2] ?? "");

const MODES: readonly Mode[] = ["reference", "fixed", "expression"];

/** Where a name comes from, as its group in the list of references. */
const ORIGINS: Record<ScopeName["origin"], string> = wordsOf(
  ["input", "parameter", "step", "wait", "loop", "variable", "module"],
  (origin) => i18n.t(`parts:origins.${origin}`),
);

/**
 * The headers an HTTP step often sends. Not Idempotency-Key nor Content-Type: the engine sends
 * them itself, the key of the step and the JSON of the body, and one given here would replace it.
 */
const HEADERS = ["Accept", "Authorization"];

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

interface Suggestion {
  value: string;
  hint?: string | undefined;
}

/** Suggestions under a label; an empty label, a list of one group. */
interface SuggestionGroup {
  value: string;
  items: Suggestion[];
}

/**
 * The names a reference can take, by where they come from, each followed by its fields: those
 * the index knows of the whole input first, then those TypeScript gives, once each.
 */
function referenceGroups(
  names: readonly OfferedName[],
  inputFields: readonly string[],
  fields: ReadonlyMap<string, readonly string[]>,
) {
  const groups = new Map<string, Suggestion[]>();
  for (const name of names) {
    const group = ORIGINS[name.origin];
    const items = groups.get(group) ?? [];
    items.push({ value: name.name, hint: name.type });
    const listed = new Set<string>();
    const indexed = name.origin === "input" && name.whole ? inputFields : [];
    for (const reference of [
      ...indexed.map((field) => `${name.name}.${field}`),
      ...(fields.get(name.name) ?? []),
    ]) {
      if (listed.has(reference)) continue;
      listed.add(reference);
      items.push({
        value: reference,
        hint: name.fieldTypes?.[reference.slice(name.name.length + 1)],
      });
    }
    groups.set(group, items);
  }
  return [...groups].map(([value, items]): SuggestionGroup => ({ value, items }));
}

/**
 * What a value writes, as a key: a reference and an expression by their code, the same code said
 * as another kind having nothing to write; a fixed value by itself.
 */
function keyOf(value: ValueInput | undefined): string {
  if (!value) return "";
  if ("reference" in value) return `code:${value.reference}`;
  if ("expression" in value) return `code:${value.expression}`;
  return `code:${fixedCode(value.fixed)}`;
}

/**
 * A fixed value as the writer writes it, whatever its quotes in the code: the expression `1` is the
 * fixed value 1, and `'x'` the fixed value "x".
 */
const fixedCode = (fixed: string | number | boolean | null) =>
  typeof fixed === "string" ? JSON.stringify(fixed) : String(fixed);

/** The key of what the code says. */
const keyOfValue = (value: Value | undefined) =>
  value === undefined
    ? ""
    : value.kind === "fixed"
      ? `code:${fixedCode(value.fixed)}`
      : `code:${value.code}`;

/**
 * The drafts of each mode, from what the code says. A text its field's control shows (one of the
 * values of its list, a date) is shown there; a value that is no fixed one, or none yet, starts
 * from that control when it becomes fixed.
 */
function draftsOf(value: Value | undefined, expected?: ValueType, list?: ListOf) {
  const items = shownItems(value, list) ?? [];
  const fixed = value?.kind === "fixed" ? value.fixed : undefined;
  const typed = typedOf(expected);
  const text = typeof fixed === "string" ? fixed : "";
  const choice = typed === "enum" && expected?.values?.includes(text) ? text : "";
  const date = typed === "date" && DATE.test(text) ? text : "";
  const moment =
    typed === "datetime"
      ? momentField(text)
      : typed === "moment" && value?.kind === "expression"
        ? dateField(value.code)
        : "";
  const type: FixedType =
    list !== undefined && list !== "none"
      ? listTypeOf(list)
      : fixed === null
        ? "null"
        : typeof fixed === "number"
          ? "number"
          : typeof fixed === "boolean"
            ? "boolean"
            : fixed === undefined
              ? (startOf(expected) ?? "text")
              : choice !== ""
                ? "enum"
                : date !== ""
                  ? "date"
                  : moment !== ""
                    ? "datetime"
                    : "text";
  return {
    reference: value?.kind === "reference" ? value.code : "",
    type,
    text,
    number: typeof fixed === "number" ? String(fixed) : "",
    // A yes or no still to give is neither: a click on one writes it.
    boolean:
      typeof fixed === "boolean"
        ? String(fixed)
        : value === undefined && typed === "boolean"
          ? ""
          : "true",
    choice,
    /** The values checked of a list, and the values typed of one, one per line. */
    choices: items.map(String),
    lines: items.join("\n"),
    date,
    moment,
    // What the code says, whatever it is: an expression starts from it.
    expression: value?.code ?? "",
  };
}

/**
 * The mode a value opens in: its own, a Date of a moment in UTC as a fixed one when its field is
 * a Date, or a fixed one when its field has a control of its own.
 */
const modeOf = (value: Value | undefined, expected: ValueType | undefined, list?: ListOf): Mode =>
  (value?.kind === "expression" &&
    typedOf(expected) === "moment" &&
    dateField(value.code) !== "") ||
  shownItems(value, list) !== undefined
    ? "fixed"
    : (value?.kind ?? (typedOf(expected) || typeof list === "object" ? "fixed" : "reference"));

type Drafts = ReturnType<typeof draftsOf>;

/**
 * A number as typed: a decimal one, with a point or a comma, as written in French. Anything else
 * is said here, before the writer: an exponent, a hexadecimal, a number beyond those JavaScript
 * holds exactly are written as expressions.
 */
function numberFrom(typed: string): ValueInput | string {
  const decimal = typed.replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(decimal)) return i18n.t("parts:value.notANumber");
  const number = Number(decimal);
  return Math.abs(number) > Number.MAX_SAFE_INTEGER
    ? i18n.t("parts:value.tooBig")
    : { fixed: number };
}

/** A list typed one value per line, or why one of them is none. */
function inputFromLines(type: "texts" | "numbers", lines: string): ValueInput | string {
  const items = lines
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (items.length === 0) return i18n.t("parts:value.emptyList");
  if (type === "texts") return listInput(items);
  const numbers: number[] = [];
  for (const item of items) {
    const number = numberFrom(item);
    if (typeof number === "string") return number;
    if ("fixed" in number) numbers.push(Number(number.fixed));
  }
  return listInput(numbers);
}

/** What the drafts of a mode give, why they cannot be written, or nothing yet. */
function inputFrom(mode: Mode, drafts: Drafts): ValueInput | string | undefined {
  switch (mode) {
    case "reference":
      return drafts.reference.trim() === "" ? undefined : { reference: drafts.reference.trim() };
    case "expression":
      return drafts.expression.trim() === "" ? undefined : { expression: drafts.expression.trim() };
    case "fixed":
      switch (drafts.type) {
        case "text":
          return { fixed: drafts.text };
        case "number":
          return drafts.number.trim() === "" ? undefined : numberFrom(drafts.number.trim());
        case "boolean":
          return drafts.boolean === "" ? undefined : { fixed: drafts.boolean === "true" };
        case "null":
          return { fixed: null };
        case "enum":
          return drafts.choice === "" ? undefined : { fixed: drafts.choice };
        case "choices":
          return drafts.choices.length === 0
            ? i18n.t("parts:value.emptyChoices")
            : listInput(drafts.choices);
        case "texts":
        case "numbers":
          return inputFromLines(drafts.type, drafts.lines);
        case "date":
          return drafts.date === "" ? undefined : { fixed: drafts.date };
        case "datetime":
          return drafts.moment === "" ? undefined : { fixed: momentText(drafts.moment) };
        case "moment":
          // A Date: the expression of one, which the field shows again when it is read.
          return drafts.moment === ""
            ? undefined
            : { expression: `new Date(${JSON.stringify(momentText(drafts.moment))})` };
      }
  }
}

/** Whether the list of a field of names is open, and a name in it chosen with the keyboard. */
interface ListState {
  open: boolean;
  highlighted: boolean;
}

const CLOSED: ListState = { open: false, highlighted: false };

/** A key pressed in a field of names, with Base UI's way to keep its own handler from running. */
type NamesKeyEvent = React.KeyboardEvent<HTMLInputElement> & { preventBaseUIHandler?: () => void };

/**
 * A field that offers names as one types, by group. Its list opens only with a name in it: an
 * open list hides the rest of the drawer from a screen reader, and one with nothing to show
 * would hide it for nothing. With no name to offer at all, it is a plain field. Échap closes the
 * list, and nothing more; with the list closed, it is the field's (`onKeyDown`).
 */
function NamesField({
  groups,
  value,
  onChange,
  onPick,
  onKeyDown,
  onBlur,
  inputRef,
  openOnClick = false,
  ...input
}: {
  groups: readonly SuggestionGroup[];
  /** A click in the field opens the whole list: names to pick among, rather than to type. */
  openOnClick?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** A name picked in the list. */
  onPick?: (value: string) => void;
  onKeyDown: (event: NamesKeyEvent, list: ListState) => void;
  onBlur?: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
} & Omit<React.ComponentProps<"input">, "value" | "onChange" | "onKeyDown" | "onBlur" | "ref">) {
  const filter = Autocomplete.useFilter();
  const [open, setOpen] = useState(false);
  const highlighted = useRef<Suggestion | undefined>(undefined);
  // Opened over a name already there, the list shows them all: they are looked for, not that one.
  const [typing, setTyping] = useState(false);
  const query = typing ? value.trim() : "";
  const shown = useMemo(
    () =>
      groups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => filter.contains(item, query, (one) => one.value)),
        }))
        .filter((group) => group.items.length > 0),
    [groups, query, filter],
  );
  if (!groups.some((group) => group.items.length > 0)) {
    return (
      <Input
        ref={inputRef}
        {...input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => onKeyDown(event, CLOSED)}
        onBlur={onBlur}
      />
    );
  }
  const listOpen = open && shown.length > 0;
  return (
    <Autocomplete.Root
      items={groups}
      filteredItems={shown}
      value={value}
      open={listOpen}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTyping(false);
      }}
      openOnInputClick={openOnClick}
      readOnly={input.readOnly}
      itemToStringValue={(item: Suggestion) => item.value}
      onItemHighlighted={(item) => {
        highlighted.current = item;
      }}
      onValueChange={(next, details) => {
        setTyping(true);
        onChange(next);
        if (details.reason === "item-press") onPick?.(next);
      }}
    >
      <Autocomplete.Input
        ref={inputRef}
        render={<Input />}
        {...input}
        onBlur={onBlur}
        onKeyDown={(event: NamesKeyEvent) => {
          if (event.key === "Escape") {
            // Never Base UI's: with the list closed, it empties the field.
            event.preventBaseUIHandler?.();
            if (listOpen) {
              event.preventDefault();
              setOpen(false);
              setTyping(false);
              return;
            }
          }
          onKeyDown(event, { open: listOpen, highlighted: listOpen && !!highlighted.current });
        }}
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner className="z-50 outline-hidden" sideOffset={4} align="start">
          <Autocomplete.Popup className="w-[max(var(--anchor-width),16rem)] max-w-(--available-width) rounded-[10px] border bg-popover py-1 text-popover-foreground shadow-lg">
            <Autocomplete.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain">
              {(group: SuggestionGroup) => (
                <Autocomplete.Group key={group.value} items={group.items} className="py-1">
                  {group.value !== "" && (
                    <Autocomplete.GroupLabel className="px-3 py-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
                      {group.value}
                    </Autocomplete.GroupLabel>
                  )}
                  <Autocomplete.Collection>
                    {(item: Suggestion) => (
                      <Autocomplete.Item
                        key={item.value}
                        value={item}
                        className={cn(
                          menuItem,
                          "mx-1 flex justify-between gap-3 px-2 font-mono text-xs",
                        )}
                      >
                        <span className="truncate">{item.value}</span>
                        {item.hint && (
                          <span className="truncate text-muted-foreground">{item.hint}</span>
                        )}
                      </Autocomplete.Item>
                    )}
                  </Autocomplete.Collection>
                </Autocomplete.Group>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}

/**
 * A value: a reference to a name the code has there (picked in a list, or typed), a fixed value
 * of a type, or an expression. What is typed is written when its field is left or on Entrée, a
 * name when it is picked, yes or no and null when they are chosen; a field left untouched writes
 * nothing. It says there why it could not be. Échap puts the value back as the code says it, and
 * leaves the drawer open; with the list of names open, it closes the list only; with nothing to
 * put back, it closes the drawer. Read only, it is still read in full, and reached with the
 * keyboard.
 */
export function ValueEditor({
  label,
  value,
  expected,
  list,
  names,
  inputFields,
  hint: given,
  disabled,
  complete,
  onShowCode,
  onCommit,
}: {
  label: string;
  /** What the code says; none for a value still to give. */
  value: Value | undefined;
  /**
   * The field of a schema the value is given to, when it is known: a boolean, a list of values, a
   * date or a moment then have a control of their own as a fixed value, and one still to give
   * opens on it.
   */
  expected?: ValueType | undefined;
  /** What the list holds, when the value is one: given as fixed values, they are checked or typed. */
  list?: ListOf | undefined;
  names: readonly OfferedName[];
  inputFields: readonly string[];
  hint?: ReactNode;
  /** Read only: nothing is written. */
  disabled: boolean;
  /** What TypeScript proposes as an expression is typed; none: nothing is proposed. */
  complete?: Complete | undefined;
  /** Opens the Code view at the value, from its expression; none: no way there. */
  onShowCode?: (() => void) | undefined;
  onCommit: (value: ValueInput) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  // Written from inside it: when the code reads the value back as another kind, the input it was
  // in goes, and the focus goes to the one there now, not to the page.
  const refocus = useRef(false);
  const [mode, setMode] = useState<Mode>(() => modeOf(value, expected, list));
  const [drafts, setDrafts] = useState(() => draftsOf(value, expected, list));
  const hint = list === undefined ? given : listHint(mode, list);
  // The values checked, until the code has them all: one checked while the one before is written
  // stays checked when the code is read again with that one only.
  const [checked, setChecked] = useState<readonly string[]>();
  // Something typed since the value was last put back: only then does leaving the field write.
  const [touched, setTouched] = useState(false);
  const current = keyOfValue(value);
  const { busy, error, setError, commit, putBack, fieldProps } = useCommit<ValueInput>({
    current,
    disabled,
    // Refused, or failed: the code says nothing new, and a later change from elsewhere takes no
    // focus. Cleared where the write ends, a second refusal the same as the first included.
    onCommit: async (next) => {
      try {
        const why = await onCommit(next);
        if (why !== undefined) {
          refocus.current = false;
          setChecked(undefined);
        }
        return why;
      } catch (failure) {
        refocus.current = false;
        setChecked(undefined);
        throw failure;
      }
    },
    onSync: () => {
      const read = draftsOf(value, expected, list);
      const waiting = checked !== undefined && keyOf(listInput(checked)) !== current;
      setMode(modeOf(value, expected, list));
      setDrafts(waiting ? { ...read, choices: [...checked] } : read);
      if (!waiting) setChecked(undefined);
      setTouched(false);
    },
  });
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const there =
      document.getElementById(id) ??
      group.current?.querySelector<HTMLElement>("select, input, textarea");
    there?.focus();
  }, [current, id]);
  // The fields of the names, asked of TypeScript at the focus of the reference.
  const fieldsOf = useFieldsOf(names);
  const groups = useMemo(
    () => referenceGroups(names, inputFields, fieldsOf.fields),
    [names, inputFields, fieldsOf.fields],
  );
  // Something to put back: a kind, a draft or a refusal the code does not say.
  const differs =
    mode !== modeOf(value, expected, list) ||
    JSON.stringify(drafts) !== JSON.stringify(draftsOf(value, expected, list)) ||
    error !== undefined;
  const draft = (change: Partial<Drafts>) => {
    setDrafts((now) => ({ ...now, ...change }));
    setTouched(true);
    setError(undefined);
  };
  /** Writes what is given, or what the drafts of the mode give; says why a draft cannot be. */
  const write = (next: ValueInput | string | undefined = inputFrom(mode, drafts)) => {
    if (typeof next === "string") {
      setError(next);
      return;
    }
    if (next === undefined) return;
    // Only when it is written: a field the focus left meanwhile is not taken back later.
    if (commit(next, keyOf(next)) && group.current?.contains(document.activeElement)) {
      refocus.current = true;
    }
  };
  const keys = (event: React.KeyboardEvent<HTMLElement>, suggestions: ListState = CLOSED) => {
    if (event.key === "Enter") {
      // A name chosen in the list: picking it writes it, and only it.
      if (suggestions.highlighted) return;
      event.preventDefault();
      write();
    } else if (event.key === "Escape" && !suggestions.open && differs) {
      // The first Échap puts the value back; the next closes the drawer.
      event.preventDefault();
      event.stopPropagation();
      putBack();
      setDrafts(draftsOf(value, expected, list));
      setChecked(undefined);
    }
  };
  /** Written at once; a value still to give waits for its button, to be given with the others. */
  const check = (choice: string, on: boolean) => {
    if (typeof list !== "object") return;
    const choices = list.values.filter((one) =>
      one === choice ? on : drafts.choices.includes(one),
    );
    const next = { ...drafts, choices };
    setDrafts(next);
    setError(undefined);
    if (value === undefined) return;
    setChecked(choices.length === 0 ? undefined : choices);
    write(inputFrom("fixed", next));
  };
  const leave = () => {
    if (touched) write();
  };
  const typeSelect = useSelectChoice((type, written) => {
    const next = { ...drafts, type: type as FixedType };
    setDrafts(next);
    setError(undefined);
    // Yes, no and null have nothing more to type.
    if (written && (type === "boolean" || type === "null")) write(inputFrom("fixed", next));
  });
  const typed = typedOf(expected);
  // A value of its list, written as it is picked, as a type is.
  const choiceSelect = useSelectChoice((choice, written) => {
    const next = { ...drafts, choice };
    setDrafts(next);
    setError(undefined);
    if (written) write(inputFrom("fixed", next));
  });
  // What names the field of the value and says why it was refused; a list takes no `readOnly`.
  const named = { id, "data-value": "", ...fieldProps(id, hint !== undefined) };
  const field = { ...named, readOnly: disabled || busy };
  return (
    <div
      ref={group}
      role="group"
      aria-labelledby={`${id}-label`}
      data-invalid={error ? true : undefined}
      className="flex flex-col gap-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          id={`${id}-label`}
          htmlFor={id}
          className="text-xs font-medium text-muted-foreground"
        >
          {label}
        </label>
        <Segmented
          label={t("value.kindOf", { name: label })}
          size="sm"
          value={mode}
          options={MODES.filter((one) => list !== "none" || one !== "fixed").map((value) => ({
            value,
            label: t(`value.modes.${value}`),
          }))}
          disabled={disabled}
          onChange={(next) => {
            setMode(next);
            setTouched(false);
            setError(undefined);
          }}
        />
      </div>
      {mode === "reference" && (
        <NamesField
          {...field}
          groups={groups}
          value={drafts.reference}
          placeholder={t("value.choose")}
          className="font-mono"
          openOnClick
          onChange={(next) => draft({ reference: next })}
          onPick={(next) => write({ reference: next })}
          onKeyDown={keys}
          // Read only, nothing is asked: nothing would be written.
          onFocus={() => {
            if (!disabled) void fieldsOf.ask(complete);
          }}
          onBlur={() => {
            fieldsOf.stop();
            leave();
          }}
        />
      )}
      {mode === "fixed" && typeof list === "object" && (
        <div className="flex flex-col items-start gap-2">
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {list.values.map((choice) => (
              <label key={choice} className="flex items-center gap-2 font-mono text-xs">
                <Checkbox
                  checked={drafts.choices.includes(choice)}
                  disabled={disabled}
                  aria-invalid={field["aria-invalid"]}
                  aria-describedby={field["aria-describedby"]}
                  onChange={(event) => check(choice, event.target.checked)}
                  onKeyDown={keys}
                />
                {choice}
              </label>
            ))}
          </div>
          {value === undefined && (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled || busy}
              onClick={() => write(inputFrom("fixed", drafts))}
            >
              {t("value.confirm")}
            </Button>
          )}
        </div>
      )}
      {mode === "fixed" && (list === "texts" || list === "numbers") && (
        <Textarea
          {...field}
          value={drafts.lines}
          rows={3}
          className="font-mono"
          onChange={(event) => draft({ lines: event.target.value })}
          onBlur={leave}
          onKeyDown={(event) => {
            // Entrée starts the next value.
            if (event.key !== "Enter" || event.ctrlKey || event.metaKey) keys(event);
          }}
        />
      )}
      {mode === "fixed" && list === undefined && (
        <div className="flex gap-2">
          <Select
            aria-label={t("value.typeOf", { name: label })}
            value={drafts.type}
            disabled={disabled}
            // As wide as the browser makes a list: its longest type, whole, in either font size.
            wrapperClassName="shrink-0"
            {...typeSelect}
          >
            {fixedTypes(typed).map((type) => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </Select>
          {drafts.type === "enum" && (
            <Select
              {...named}
              value={drafts.choice}
              disabled={disabled}
              wrapperClassName="min-w-0 flex-1"
              className="font-mono"
              {...choiceSelect}
            >
              {/* Until one is picked: the list writes nothing of its own. */}
              {drafts.choice === "" && (
                <option value="" disabled>
                  {t("value.choose")}
                </option>
              )}
              {expected?.values?.map((choice) => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))}
            </Select>
          )}
          {drafts.type === "date" && (
            <Input
              {...field}
              type="date"
              value={drafts.date}
              className="w-auto"
              onChange={(event) => draft({ date: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {(drafts.type === "datetime" || drafts.type === "moment") && (
            <Input
              {...field}
              type="datetime-local"
              value={drafts.moment}
              className="w-auto"
              onChange={(event) => draft({ moment: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "text" && (
            <Input
              {...field}
              value={drafts.text}
              onChange={(event) => draft({ text: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "number" && (
            <Input
              {...field}
              value={drafts.number}
              inputMode="decimal"
              onChange={(event) => draft({ number: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "boolean" && (
            <Segmented
              label={t("value.yesOrNo", { name: label })}
              size="sm"
              value={drafts.boolean}
              options={[
                { value: "true", label: t("value.yes") },
                { value: "false", label: t("value.no") },
              ]}
              disabled={disabled}
              aria-describedby={field["aria-describedby"]}
              className="self-center"
              onChange={(boolean) => {
                const next = { ...drafts, boolean };
                setDrafts(next);
                write(inputFrom("fixed", next));
              }}
            />
          )}
        </div>
      )}
      {mode === "expression" && (
        <ExpressionField
          {...field}
          label={label}
          complete={complete}
          // Only to a value the code has: one still to give is nowhere yet.
          onShowCode={value === undefined ? undefined : onShowCode}
          value={drafts.expression}
          placeholder="input.amount > 100"
          onValue={(expression) => draft({ expression })}
          onBlur={leave}
          onKeyDown={(event) => keys(event)}
        />
      )}
      {hint !== undefined && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {hint}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** How a list of fields names what it holds: fields, or the columns a database step writes. */
interface FieldWords {
  add: string;
  name: string;
  takeOff: (name: string) => string;
  unnamed: string;
  exists: string;
}

const FIELD_WORDS: FieldWords = {
  get add() {
    return i18n.t("parts:fields.add");
  },
  get name() {
    return i18n.t("parts:fields.name");
  },
  takeOff: (name) => i18n.t("parts:fields.remove", { name }),
  get unnamed() {
    return i18n.t("parts:fields.unnamed");
  },
  get exists() {
    return i18n.t("parts:fields.exists");
  },
};

const COLUMN_WORDS: FieldWords = {
  get add() {
    return i18n.t("parts:columns.add");
  },
  get name() {
    return i18n.t("parts:column");
  },
  takeOff: (name) => i18n.t("parts:columns.remove", { name }),
  get unnamed() {
    return i18n.t("parts:chooseColumn");
  },
  get exists() {
    return i18n.t("parts:columns.exists");
  },
};

/** Where the focus of a list of fields goes once what it waits for is drawn. */
type FocusTo =
  | { to: "name" }
  | { to: "add" }
  /** The field just added, once its row is there. */
  | { to: "field"; name: string }
  /** The field taken off, once its row is gone: the next one, or the button that adds one. */
  | { to: "gone"; name: string; next: string | undefined };

/**
 * The fields of an object the code writes (what an emission sends, what a wait matches, the
 * headers and the body of a request): each a value, taken off with its button; a new one is
 * named, then given its value, and written then. A name the object has is refused, in any letters
 * where they are the same name (the headers of a request). The buttons
 * wait while a field is written or taken off, and the focus never falls to the page: it goes to
 * the name of a field to add, back to the button, to the field added, to the next one.
 */
export function FieldsEditor({
  label,
  fields,
  known,
  suggest = plainSuggestions,
  refuse,
  startEmpty = false,
  fieldOf,
  names,
  inputFields,
  hint,
  caseInsensitive = false,
  words = FIELD_WORDS,
  readOnly,
  disabled,
  completeFor,
  showFor,
  action,
  onSet,
}: {
  label: string;
  fields: Fields | undefined;
  /** Beside its title: the switch « Champs | JSON » of its group. */
  action?: ReactNode;
  /** How it names what it holds: fields, unless they are columns. */
  words?: FieldWords;
  /** The names the fields can take, offered first: those of the event. */
  known: readonly string[];
  /** How the names it can still take are offered: one list, unless it groups or marks them. */
  suggest?: (free: readonly string[]) => SuggestionGroup[];
  /** Why a name typed cannot be given a value, when it cannot: a column its table does not have. */
  refuse?: ((name: string) => string | undefined) | undefined;
  /**
   * A new field starts with no name rather than the first it can take: columns, whose first is
   * often the id the database fills.
   */
  startEmpty?: boolean;
  /** The field of the schema a name is, when it is known: what its value's control is (P15). */
  fieldOf?: ((name: string) => ValueType | undefined) | undefined;
  /** Whether two names in other letters are the same: those of headers, which HTTP reads so. */
  caseInsensitive?: boolean;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  hint?: ReactNode;
  /** Read only: no field is added nor taken off, and the buttons that would are not shown. */
  readOnly: boolean;
  /** Nothing is added, changed or taken off: read only, or a merge on its way. */
  disabled: boolean;
  /** What TypeScript proposes in the expression of a field, by its name. */
  completeFor?: ((name: string) => Complete) | undefined;
  /** Opens the Code view at the value of a field, by its name. */
  showFor?: ((name: string) => () => void) | undefined;
  /** Sets a field, or takes it off (`value` undefined). */
  onSet: (name: string, value: ValueInput | undefined) => Promise<string | undefined>;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusTo = useRef<FocusTo | undefined>(undefined);
  const [adding, setAdding] = useState<string>();
  // The field added, until the code is read again with it: its row stays until then.
  const [added, setAdded] = useState<string>();
  const [addBusy, setAddBusy] = useState(false);
  // The field taken off, until its row goes.
  const [removing, setRemoving] = useState<string>();
  const [error, setError] = useState<string>();
  const list = fields && "fields" in fields ? fields.fields : [];
  const same = (a: string, b: string) =>
    caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
  const free = known.filter((name) => !list.some((field) => same(field.name, name)));
  if (added !== undefined && list.some((field) => field.name === added)) {
    setAdded(undefined);
    setAdding(undefined);
  }
  if (removing !== undefined && !list.some((field) => field.name === removing)) {
    setRemoving(undefined);
  }
  useLayoutEffect(() => {
    const want = focusTo.current;
    const root = section.current;
    if (!want || !root) return;
    const row = (name: string) =>
      [...root.querySelectorAll<HTMLElement>("[data-field]")].find(
        (element) => element.dataset.field === name,
      );
    // Only when the focus fell to the page: not taken from where it went meanwhile.
    const lost = () => document.activeElement === null || document.activeElement === document.body;
    switch (want.to) {
      case "name":
      case "add": {
        const target = want.to === "name" ? nameInput.current : addButton.current;
        if (!target) return;
        focusTo.current = undefined;
        target.focus();
        // The name offered, selected: one typed takes its place, never goes after it (`idtotal`,
        // test of 2026-12-13).
        if (target instanceof HTMLInputElement) target.select();
        return;
      }
      case "field": {
        const there = row(want.name);
        if (!there) return;
        focusTo.current = undefined;
        if (lost()) {
          (
            there.querySelector<HTMLElement>("[data-value]") ??
            there.querySelector<HTMLElement>("input, select")
          )?.focus();
        }
        return;
      }
      case "gone": {
        if (row(want.name)) return;
        focusTo.current = undefined;
        if (!lost()) return;
        const next = want.next === undefined ? undefined : row(want.next);
        (next?.querySelector<HTMLElement>("[data-take-off]") ?? addButton.current)?.focus();
      }
    }
  });
  const takeOff = async (name: string, next: string | undefined) => {
    setRemoving(name);
    setError(undefined);
    try {
      const why = await onSet(name, undefined);
      setError(why);
      if (why === undefined) focusTo.current = { to: "gone", name, next };
      else setRemoving(undefined);
    } catch (failure) {
      console.error(failure);
      setError(writeFailed());
      setRemoving(undefined);
    }
  };
  const cancel = () => {
    setAdding(undefined);
    focusTo.current = { to: "add" };
  };
  const waiting = addBusy || added !== undefined || removing !== undefined;
  return (
    <section ref={section} aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
          {label}
        </h3>
        {action}
      </div>
      {hint !== undefined && <p className="-mt-1 text-xs text-muted-foreground">{hint}</p>}
      {fields && "code" in fields ? (
        <InCode code={fields.code} then={t("inCode.it")} />
      ) : (
        <>
          {list.map((field, index) => (
            <div
              key={field.name}
              data-field={field.name}
              className="flex items-start gap-1 rounded-md border p-2"
            >
              <div className="min-w-0 flex-1">
                <ValueEditor
                  label={field.name}
                  value={field.value}
                  expected={fieldOf?.(field.name)}
                  names={names}
                  inputFields={inputFields}
                  disabled={disabled || removing === field.name}
                  complete={completeFor?.(field.name)}
                  onShowCode={showFor?.(field.name)}
                  onCommit={(value) => onSet(field.name, value)}
                />
              </div>
              {!readOnly && (
                <IconButton
                  label={words.takeOff(field.name)}
                  data-take-off=""
                  disabled={waiting || disabled}
                  onClick={() =>
                    void takeOff(field.name, (list[index + 1] ?? list[index - 1])?.name)
                  }
                >
                  <X aria-hidden />
                </IconButton>
              )}
            </div>
          ))}
          {adding !== undefined ? (
            <div className="flex flex-col gap-2 rounded-md border border-dashed p-2">
              <NamesField
                inputRef={nameInput}
                groups={suggest(free)}
                openOnClick
                value={adding}
                aria-label={words.name}
                placeholder={words.name}
                className="font-mono"
                readOnly={addBusy || added !== undefined}
                onChange={(name) => setAdding(name)}
                onKeyDown={(event, state) => {
                  if (event.key === "Enter" && !state.highlighted) event.preventDefault();
                  if (event.key === "Escape" && !waiting) {
                    // Échap gives up the field, and leaves the drawer open.
                    event.preventDefault();
                    event.stopPropagation();
                    cancel();
                  }
                }}
              />
              <ValueEditor
                // Its control follows the field named: it opens again on that of a boolean, a list
                // of values or a date once the name is one, whatever was typed for another.
                key={startOf(fieldOf?.(adding.trim())) ?? ""}
                label={adding.trim() || t("value.label")}
                value={undefined}
                expected={fieldOf?.(adding.trim())}
                names={names}
                inputFields={inputFields}
                disabled={disabled || added !== undefined}
                complete={completeFor?.(adding.trim())}
                onCommit={async (value) => {
                  const name = adding.trim();
                  if (name === "") return words.unnamed;
                  if (list.some((field) => same(field.name, name))) return words.exists;
                  const refused = refuse?.(name);
                  if (refused !== undefined) return refused;
                  setAddBusy(true);
                  try {
                    const why = await onSet(name, value);
                    if (why === undefined) {
                      setAdded(name);
                      focusTo.current = { to: "field", name };
                    }
                    return why;
                  } finally {
                    setAddBusy(false);
                  }
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                disabled={addBusy || added !== undefined}
                onClick={cancel}
              >
                {t("common:actions.cancel")}
              </Button>
            </div>
          ) : (
            !readOnly && (
              <Button
                ref={addButton}
                variant="ghost"
                size="sm"
                className="self-start"
                disabled={removing !== undefined || disabled}
                onClick={() => {
                  setAdding(startEmpty ? "" : (free[0] ?? ""));
                  setError(undefined);
                  focusTo.current = { to: "name" };
                }}
              >
                <Plus aria-hidden /> {words.add}
              </Button>
            )
          )}
        </>
      )}
      <FieldError className="text-xs">{error}</FieldError>
    </section>
  );
}

/** The names a field can still take, in one list. */
const plainSuggestions = (free: readonly string[]): SuggestionGroup[] => [
  { value: "", items: free.map((name) => ({ value: name })) },
];

/**
 * The columns an insert can still give a value, those it must give first and marked, those the
 * database or Drizzle fills apart, last: its id, its date of creation.
 */
const insertSuggestions =
  (facts: Readonly<Record<string, ColumnFacts>>) =>
  (free: readonly string[]): SuggestionGroup[] => {
    const required = free.filter((name) => facts[name]?.required);
    const filled = free.filter((name) => facts[name]?.filled);
    const others = free.filter((name) => !facts[name]?.required && !facts[name]?.filled);
    return [
      {
        value: "",
        items: [
          ...required.map((name) => ({ value: name, hint: i18n.t("parts:insert.required") })),
          ...others.map((name) => ({ value: name })),
        ],
      },
      { value: i18n.t("parts:insert.filled"), items: filled.map((name) => ({ value: name })) },
    ];
  };

/**
 * Under the values of an insert: the columns it must give and does not yet, then what the others
 * take. The database refuses a row without them; only TypeScript said so, in the Code view.
 */
function InsertHint({ missing }: { missing: readonly string[] }) {
  const { t } = useTranslation("parts");
  return (
    <>
      {missing.length > 0 && (
        <span className="block font-medium text-amber-800 dark:text-amber-400">
          <Trans
            t={t}
            count={missing.length}
            i18nKey="insert.missing"
            values={{ fields: missing.join(", ") }}
            components={{ fields: <span className="font-mono" /> }}
          />
        </span>
      )}
      {t("insert.others")}
    </>
  );
}

/**
 * What TypeScript proposes in the expression of a field, by its name: where the writer would
 * write the field under that name, or under a placeholder when it has none yet or one the writer
 * refuses (a header name HTTP would not take), so that its value is still completed. And the way
 * to the value of a field in the Code view, by its name.
 */
const fieldsPlaced = ({ completeAt, showAt }: ValuePlaces, part: PartAt, where: FieldsIn) => ({
  completeFor:
    completeAt &&
    ((name: string) =>
      completeAt(
        (value) => ({ kind: "field", ...part, in: where, name: name || ANY_FIELD, value }),
        (value) => ({ kind: "field", ...part, in: where, name: ANY_FIELD, value }),
      )),
  showFor:
    showAt &&
    ((name: string) => showAt((value) => ({ kind: "field", ...part, in: where, name, value }))),
});

/** The method, the address, the headers and the body of an HTTP step. */
function RequestValues({
  request,
  part,
  names,
  inputFields,
  readOnly,
  disabled,
  places,
  onEdit,
}: {
  request: HttpRequest;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  readOnly: boolean;
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  if (request.code !== undefined) {
    return (
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="request.inCode"
          values={{ code: request.code }}
          components={{ code: <code className="font-mono break-all" /> }}
        />
      </p>
    );
  }
  const set = (where: FieldsIn) => (name: string, value: ValueInput | undefined) =>
    onEdit({ kind: "field", ...part, in: where, name, value });
  return (
    <div className="flex flex-col gap-4">
      {request.methodCode !== undefined ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("request.method")}</span>
          <InCode code={request.methodCode} then={t("inCode.method")} />
        </div>
      ) : (
        // Picked in the list, written at once; a method written outside it shows as it is.
        <ChoiceSelect
          label={t("request.method")}
          value={request.method}
          options={METHODS}
          disabled={disabled}
          className="w-32"
          tone={(method) => cn("font-mono font-semibold", methodTone(method))}
          onChoose={(method) => onEdit({ kind: "request", ...part, method })}
        />
      )}
      <ValueEditor
        label={t("request.address")}
        value={request.url}
        names={names}
        inputFields={inputFields}
        disabled={disabled}
        {...placed(places, (url) => ({ kind: "request", ...part, url }))}
        onCommit={(url) => onEdit({ kind: "request", ...part, url })}
      />
      <FieldsOrJson
        label={t("request.headers")}
        written={request.headers}
        words={WHOLE_WORDS.headers}
        editor={{
          known: HEADERS,
          caseInsensitive: true,
          names,
          inputFields,
          readOnly,
          disabled,
          ...fieldsPlaced(places, part, "headers"),
          onSet: set("headers"),
        }}
        complete={places.completeAt?.((value) => ({
          kind: "whole",
          ...part,
          in: "headers",
          value,
        }))}
        onWrite={(value) => onEdit({ kind: "whole", ...part, in: "headers", value })}
      />
      <FieldsOrJson
        label={t("request.body")}
        written={request.body}
        words={WHOLE_WORDS.body}
        editor={{
          known: [],
          names,
          inputFields,
          readOnly,
          disabled,
          ...fieldsPlaced(places, part, "body"),
          onSet: set("body"),
        }}
        complete={places.completeAt?.((value) => ({ kind: "request", ...part, body: value }))}
        onWrite={(body) => onEdit({ kind: "request", ...part, body })}
      />
    </div>
  );
}

type Side = "fields" | "json";
const SIDES: { value: Side; label: string; icon: ReactNode }[] = [
  {
    value: "fields",
    get label() {
      return i18n.t("parts:whole.fields");
    },
    icon: <List aria-hidden />,
  },
  { value: "json", label: "JSON", icon: <Braces aria-hidden /> },
];

/** How a group of fields speaks of itself on its two sides. */
interface WholeWords {
  /** The name of the switch between its sides. */
  sides: string;
  /** On the fields side, when it is not written field by field. */
  notFields: string;
  /** What the JSON side takes. */
  takes: string;
  /** What an empty JSON side does. */
  empty: string;
}

const WHOLE_WORDS = {
  body: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.body.${word}`),
  ),
  headers: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.headers.${word}`),
  ),
  payload: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.payload.${word}`),
  ),
  match: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.match.${word}`),
  ),
} satisfies Record<string, WholeWords>;

/** A group of fields as the reader gives it: field by field, in code, or as one value. */
type Written = Fields | { value: Value } | undefined;

/**
 * Code read at its place in a file, its lines after the first brought to the left edge as the
 * first is: `{` at the end of `body: {`, then its properties at the indentation of the file.
 */
function atLeftEdge(code: string) {
  const lines = code.split("\n");
  const indents = lines
    .slice(1)
    .filter((line) => line.trim() !== "")
    .map((line) => /^[ \t]*/.exec(line)![0].length);
  const cut = indents.length === 0 ? 0 : Math.min(...indents);
  return [lines[0], ...lines.slice(1).map((line) => line.slice(Math.min(cut, line.length)))].join(
    "\n",
  );
}

/** A group as its « JSON » side shows it: an object of fields one per line, or its code. */
function wholeText(written: Written) {
  if (written === undefined) return "";
  if ("value" in written) return atLeftEdge(written.value.code);
  if ("code" in written) return atLeftEdge(written.code);
  if (written.fields.length === 0) return "{}";
  const key = (name: string) => (PLAIN_NAME.test(name) ? name : JSON.stringify(name));
  const lines = written.fields.map(
    (field) => `  ${key(field.name)}: ${atLeftEdge(field.value.code).replaceAll("\n", "\n  ")},`,
  );
  return `{\n${lines.join("\n")}\n}`;
}

/**
 * A group of fields on two sides (V2-organigramme, « Champs | JSON »): its fields one by one, or
 * the whole of it as code, for what the fields cannot say, a nested object, a list, a reference.
 * It opens on the fields when it is written field by field, or has none yet.
 */
function FieldsOrJson({
  label,
  written,
  words,
  editor,
  complete,
  onWrite,
}: {
  label: string;
  written: Written;
  words: WholeWords;
  /** The fields side, as the editor of fields takes it. */
  editor: Omit<ComponentProps<typeof FieldsEditor>, "label" | "fields" | "action">;
  complete: Complete | undefined;
  /** Writes the whole group, or takes it off (`null`). */
  onWrite: (value: ValueInput | null) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [side, setSide] = useState<Side>(() =>
    written === undefined || "fields" in written ? "fields" : "json",
  );
  const action = (
    <Segmented size="sm" label={words.sides} value={side} options={SIDES} onChange={setSide} />
  );
  if (side === "fields" && (written === undefined || "fields" in written)) {
    return <FieldsEditor {...editor} label={label} fields={written} action={action} />;
  }
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
          {label}
        </h3>
        {action}
      </div>
      {side === "fields" ? (
        <p className="text-xs text-muted-foreground">{words.notFields}</p>
      ) : (
        <WholeCode
          label={t("whole.asJson", { name: label })}
          written={written}
          words={words}
          disabled={editor.disabled}
          complete={complete}
          onWrite={onWrite}
        />
      )}
    </section>
  );
}

/**
 * The « JSON » side of a group: the whole of it as code, in the colours of the editor, written in
 * its place when it changes. Entrée starts a line; Ctrl Entrée writes, as leaving the field does;
 * Échap puts the code back, then closes the drawer. Emptied, it is taken off. The field is the
 * drawer's own, without the folding of the mockup: the drawer does not pull CodeMirror in.
 */
function WholeCode({
  label,
  written,
  words,
  disabled,
  complete,
  onWrite,
}: {
  label: string;
  written: Written;
  words: WholeWords;
  disabled: boolean;
  complete: Complete | undefined;
  onWrite: (value: ValueInput | null) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const current = wholeText(written);
  const [draft, setDraft] = useState(current);
  const { error, setError, commit, putBack, fieldProps } = useCommit<ValueInput | null>({
    current,
    disabled,
    onCommit: onWrite,
    onSync: () => setDraft(current),
  });
  const field = fieldProps(id, !disabled);
  // The key of a write is the code itself, as `current` is.
  const write = () => commit(draft.trim() === "" ? null : { expression: draft }, draft);
  return (
    <div data-invalid={error ? true : undefined} className="flex flex-col gap-1">
      <ExpressionField
        {...field}
        id={id}
        label={label}
        aria-label={label}
        value={draft}
        complete={complete}
        readOnly={disabled || field.readOnly}
        onValue={(next) => {
          setDraft(next);
          setError(undefined);
        }}
        onBlur={write}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            write();
          } else if (event.key === "Escape" && draft !== current) {
            // The first Échap puts the code back; the next closes the drawer.
            event.preventDefault();
            event.stopPropagation();
            putBack();
          }
        }}
      />
      {!disabled && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {t("whole.hint", { takes: words.takes, empty: words.empty })}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A parameter written as a plain name: `orderId`, not `{ id, total }`. */
const PLAIN_NAME = /^[A-Za-z_$][\w$]*$/;

/** An input under the name of its parameter, or its place when it has none to show. */
function inputLabel(input: StepInput, index: number) {
  return input.name !== undefined && PLAIN_NAME.test(input.name)
    ? input.name
    : i18n.t("parts:inputs.numbered", { number: index + 1 });
}

/** The parameter as the method writes it, when its label does not say it: its type, its pattern. */
function inputHint(input: StepInput): ReactNode {
  if (input.name !== undefined && !PLAIN_NAME.test(input.name)) {
    const written = input.type === undefined ? input.name : `${input.name}: ${input.type}`;
    return (
      <Trans
        ns="parts"
        i18nKey="inputs.parameter"
        values={{ written }}
        components={{ code: <code className="font-mono" /> }}
      />
    );
  }
  return input.type === undefined ? undefined : (
    <Trans
      ns="parts"
      i18nKey="inputs.type"
      values={{ type: input.type }}
      components={{ code: <code className="font-mono" /> }}
    />
  );
}

/**
 * What the call of a step written as a method gives it, input by input, under the parameters of
 * its method, each with the control of its type when it is written as one (P15). A function's
 * are in its own file: named when the index knows them, by their place else.
 */
function CallInputs({
  inputs,
  ofFunction,
  part,
  names,
  inputFields,
  disabled,
  places,
  onEdit,
}: {
  inputs: StepInputs;
  /** A function the class injects: the names of its parameters come from the index, if at all. */
  ofFunction: boolean;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
        {t("inputs.title")}
      </h3>
      {"code" in inputs ? (
        <InCode code={inputs.code} then={t("inCode.them")} />
      ) : (
        <>
          {ofFunction && inputs.values.every((input) => input.name === undefined) && (
            <p className="-mt-1 text-xs text-muted-foreground">{t("inputs.byPlace")}</p>
          )}
          {inputs.values.map((input, index) => (
            <div key={index} data-input={index} className="rounded-md border p-2">
              {/*
               * Its control follows the type of its parameter (P15), which can come after its
               * value: a function's, once the index of the project is read.
               */}
              <ValueEditor
                key={input.type ?? ""}
                label={inputLabel(input, index)}
                value={input.value}
                expected={parameterValueType(input.type)}
                names={names}
                inputFields={inputFields}
                hint={inputHint(input)}
                disabled={disabled}
                {...placed(places, (value) => ({ kind: "argument", ...part, index, value }))}
                onCommit={(value) => onEdit({ kind: "argument", ...part, index, value })}
              />
            </div>
          ))}
        </>
      )}
    </section>
  );
}

/** A value given back to the writer as the code says it: a condition whose column changes. */
const inputOfValue = (value: Value): ValueInput =>
  value.kind === "reference"
    ? { reference: value.code }
    : value.kind === "fixed"
      ? { fixed: value.fixed }
      : { expression: value.code };

/** A condition given back to the writer as the code says it. */
const inputOfCondition = ({ column, operator, value }: DbCondition): DbConditionInput => ({
  column,
  operator,
  ...(value && { value: inputOfValue(value) }),
});

const OPERATORS = Object.keys(DB_SYMBOLS) as DbOperator[];
/** Each comparison as it reads, and the comparison of what is read, in the language shown. */
const symbols = () => OPERATORS.map((operator) => DB_SYMBOLS[operator]);
const operatorOf = (symbol: string) =>
  OPERATORS.find((operator) => DB_SYMBOLS[operator] === symbol);
/** « Est vide », « n'est pas vide »: no value to give. */
const NO_VALUE = new Set<DbOperator>(["isNull", "isNotNull"]);
/**
 * The comparisons whose value is one of its column (P15): not « contient », whose value is the
 * text it looks for, nor « est dans », a list.
 */
const OF_THE_COLUMN = new Set<DbOperator>(["eq", "ne", "gt", "gte", "lt", "lte"]);
/** What a comparison asks of its value, under its field. */
const VALUE_HINTS: Partial<Record<DbOperator, string>> = {
  get ilike() {
    return i18n.t("parts:comparisonHints.ilike");
  },
};
/** The control of a value: another one starts afresh. */
const keyOfControl = (expected: ValueType | undefined, list: ListOf | undefined) =>
  list === undefined
    ? (startOf(expected) ?? "")
    : `list:${typeof list === "string" ? list : list.values.join()}`;
/** `["paid"]`, `[orderId]`: a list of one string, number or name, which a comparison takes out. */
const ONE_IN_A_LIST =
  /^\[\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*\]$/;

/**
 * The value a condition keeps when its comparison changes: put in a list for « est dans », taken
 * out of a list of one for another, as it is else.
 */
function valueAcross(from: DbOperator, to: DbOperator, value: ValueInput): ValueInput {
  const code =
    "reference" in value
      ? value.reference
      : "fixed" in value
        ? JSON.stringify(value.fixed)
        : value.expression;
  if (to === "inArray" && from !== "inArray") return { expression: `[${code}]` };
  const one = from === "inArray" && to !== "inArray" ? ONE_IN_A_LIST.exec(code)?.[1] : undefined;
  return one === undefined ? value : { expression: one };
}

/** « et », « ou »: how the conditions of a level hold together, as the drawer offers it. */
const CONNECTIVES = ["and", "or"] as const satisfies DbConnective[];
const connectiveOf = (word: string) =>
  CONNECTIVES.find((connective) => DB_CONNECTIVES[connective] === word);
const OTHER: Record<DbConnective, DbConnective> = { and: "or", or: "and" };

/** A condition on its way: its column and its comparison, then its value, written with it. */
interface Adding {
  column: string;
  operator: DbOperator;
  /** The group it goes in, by its place among the conditions; `"new"`: a group of its own. */
  into?: number | "new";
}

/**
 * The conditions of a read, an update or a delete (« Où »): each a column of its table, a
 * comparison and a value, none for « est vide » and « n'est pas vide ». Those of a level are all
 * joined by « et » or all by « ou », as one `and(…)` or `or(…)` of Drizzle holds them; a group, in
 * parentheses, joins its own the other way. A new condition is given its column and its
 * comparison, then its value, and written then; so is a condition « est vide » given a comparison
 * with a value. An update and a delete keep their last one: without it, they would change or
 * delete every row.
 */
function WhereEditor({
  where,
  operation,
  columns,
  columnType,
  part,
  names,
  inputFields,
  readOnly,
  disabled,
  places,
  onEdit,
}: {
  where: NonNullable<DbOperation["where"]>;
  operation: DbOperation["operation"];
  columns: readonly string[];
  /** What a value of a column is, by its name, when the index reads it. */
  columnType?: ((column: string) => ValueType | undefined) | undefined;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  readOnly: boolean;
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const id = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  // Once a condition is written or taken off, the focus goes back to the button, not to the page.
  const refocus = useRef(false);
  const [adding, setAdding] = useState<Adding>();
  // A condition with no value given a comparison that takes one: written once its value is.
  const [choosing, setChoosing] = useState<{
    index: number;
    group?: number;
    operator: DbOperator;
  }>();
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string>();
  const items = "conditions" in where ? where.conditions : [];
  const connective = "conditions" in where ? where.connective : "and";
  const count = items.reduce(
    (sum, item) => sum + ("conditions" in item ? item.conditions.length : 1),
    0,
  );
  // The number of conditions before one was added, until the code is read again with it: its
  // form stays until then, or the condition would vanish from the drawer and come back.
  const [added, setAdded] = useState<number>();
  if (added !== undefined && ("code" in where || count !== added)) {
    setAdded(undefined);
    setAdding(undefined);
  }
  const busy = writing || added !== undefined;
  // « Groupe 1 » is the first group, whatever its place among the conditions.
  const groupNumbers = items.map(
    (_, at) => items.slice(0, at + 1).filter((item) => "connective" in item).length,
  );
  // An update's only condition, or the only one of its only group, stays: the writer refuses it.
  // So does a delete's.
  const writes = operation === "update" || operation === "delete";
  const lastOne = writes && items.length === 1;
  const [first] = items;
  // The condition a delete added from the menu starts with: « id est dans [] », which no row holds.
  const holdsNoRow =
    operation === "delete" &&
    items.length === 1 &&
    first !== undefined &&
    !("connective" in first) &&
    first.operator === "inArray" &&
    first.value?.code.replaceAll(/\s/g, "") === "[]";
  useLayoutEffect(() => {
    if (!refocus.current || !addButton.current) return;
    refocus.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      addButton.current.focus();
    }
  });
  /** Where a condition goes: among the others, in the group `group`, or in a group of its own. */
  const placeOf = (into: Adding["into"]): { group?: number; index: number } => {
    if (into === undefined) return { index: items.length };
    if (into === "new") return { group: items.length, index: 0 };
    const group = items[into];
    return { group: into, index: group && "conditions" in group ? group.conditions.length : 0 };
  };
  // One edit of the conditions at a time, in the order they are asked. A change of one writes it
  // whole, from what it is by then: started from what the drawer shows, it would undo the change
  // before it, whose code is not read again yet.
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = (make: () => Promise<string | undefined>) => {
    const made = turn.current.then(make);
    turn.current = made.catch(() => undefined);
    return made;
  };
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });
  const written = useRef({ read: items, conditions: new Map<string, DbConditionInput>() });
  /** The conditions written since the code was last read, by their place. */
  const unread = () => {
    if (written.current.read !== latest.current) {
      written.current = { read: latest.current, conditions: new Map() };
    }
    return written.current.conditions;
  };
  const edit = (index: number, condition: DbConditionInput | undefined, group?: number) =>
    onEdit({ kind: "where", ...part, ...(group === undefined ? {} : { group }), index, condition });
  /** Changes a condition, from what the code holds of it when its turn comes. */
  const change = (
    shown: DbCondition,
    index: number,
    group: number | undefined,
    next: (now: DbConditionInput) => DbConditionInput | undefined,
  ) =>
    inTurn(async () => {
      const place = `${group ?? ""}:${index}`;
      const level = group === undefined ? { conditions: latest.current } : latest.current[group];
      const read = level && "conditions" in level ? level.conditions[index] : undefined;
      const condition = next(
        unread().get(place) ?? inputOfCondition(read && !("conditions" in read) ? read : shown),
      );
      if (!condition) return undefined;
      const why = await edit(index, condition, group);
      if (why === undefined) unread().set(place, condition);
      return why;
    });
  const link = (next: DbConnective, group?: number) =>
    inTurn(() =>
      onEdit({
        kind: "connective",
        ...part,
        ...(group === undefined ? {} : { group }),
        connective: next,
      }),
    );
  const takeOff = async (index: number, group?: number) => {
    // The places of the conditions after it change: one on its way would be another's.
    setChoosing(undefined);
    setWriting(true);
    setError(undefined);
    try {
      const why = await inTurn(() => edit(index, undefined, group));
      setError(why);
      if (why === undefined) refocus.current = true;
    } catch (failure) {
      console.error(failure);
      setError(writeFailed());
    } finally {
      setWriting(false);
    }
  };
  const start = (into?: number | "new") => {
    setChoosing(undefined);
    setAdding({
      column: columns[0] ?? "",
      operator: "eq",
      ...(into === undefined ? {} : { into }),
    });
    setError(undefined);
  };
  const joiner = (label: string, held: DbConnective, group?: number) => (
    <ChoiceSelect
      label={label}
      hideLabel
      value={DB_CONNECTIVES[held]}
      options={CONNECTIVES.map((connective) => DB_CONNECTIVES[connective])}
      disabled={disabled || busy}
      className="w-20"
      title={t("filter.linkHint")}
      onChoose={(word) => link(connectiveOf(word) ?? held, group)}
    />
  );
  const conditionRow = (
    condition: DbCondition,
    index: number,
    group: number | undefined,
    removable: boolean,
  ) => {
    const { column } = condition;
    const here =
      choosing?.index === index && choosing.group === group ? choosing.operator : undefined;
    const operator = here ?? condition.operator;
    const symbol = DB_SYMBOLS[operator];
    const expected = OF_THE_COLUMN.has(operator) ? columnType?.(column) : undefined;
    const list = operator === "inArray" ? listOfColumn(columnType?.(column)) : undefined;
    /** Another comparison: with no value, or the value kept; « est vide » waits for one. */
    const compare = (next: DbOperator) =>
      change(condition, index, group, (now) => {
        setChoosing(undefined);
        if (next === now.operator) return undefined;
        if (NO_VALUE.has(next)) return { column: now.column, operator: next };
        if (!now.value) {
          setChoosing({ index, operator: next, ...(group === undefined ? {} : { group }) });
          return undefined;
        }
        return { ...now, operator: next, value: valueAcross(now.operator, next, now.value) };
      });
    return (
      <div data-condition={index} className="flex flex-col gap-2 rounded-md border p-2">
        <div className="flex items-start gap-2">
          <ChoiceSelect
            label={t("column")}
            value={column}
            options={columns}
            disabled={disabled || busy}
            className="w-full"
            onChoose={(next) =>
              change(condition, index, group, (now) => ({ ...now, column: next }))
            }
          />
          <ChoiceSelect
            label={t("comparison")}
            value={symbol}
            options={symbols()}
            disabled={disabled || busy}
            className="w-36"
            onChoose={(next) => compare(operatorOf(next) ?? condition.operator)}
          />
          {!readOnly && removable && (
            <IconButton
              label={t("filter.remove", { column })}
              className="mt-5"
              disabled={disabled || busy}
              onClick={() => void takeOff(index, group)}
            >
              <X aria-hidden />
            </IconButton>
          )}
        </div>
        {!NO_VALUE.has(operator) && (
          <ValueEditor
            // Another column, another control: a yes or no, a list, a moment.
            key={keyOfControl(expected, list)}
            label={`${column} ${symbol}`}
            value={here ? undefined : condition.value}
            expected={expected}
            list={list}
            names={names}
            inputFields={inputFields}
            hint={VALUE_HINTS[operator]}
            disabled={disabled || busy}
            {...placed(places, (typed) => ({
              kind: "where",
              ...part,
              ...(group === undefined ? {} : { group }),
              index,
              condition: { column, operator, value: typed },
            }))}
            onCommit={async (typed) => {
              const why = await change(condition, index, group, (now) => {
                // Typed for the comparison shown; another chosen just before takes it as its own.
                const to = here || NO_VALUE.has(now.operator) ? operator : now.operator;
                return {
                  column: now.column,
                  operator: to,
                  value: valueAcross(operator, to, typed),
                };
              });
              if (why === undefined && here) setChoosing(undefined);
              return why;
            }}
          />
        )}
        {here && (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            disabled={busy}
            onClick={() => setChoosing(undefined)}
          >
            {t("common:actions.cancel")}
          </Button>
        )}
      </div>
    );
  };
  const addForm = (state: Adding) => {
    const place = placeOf(state.into);
    const expected = OF_THE_COLUMN.has(state.operator)
      ? columnType?.(state.column.trim())
      : undefined;
    const list =
      state.operator === "inArray" ? listOfColumn(columnType?.(state.column.trim())) : undefined;
    const condition = (typed?: ValueInput): DbConditionInput => ({
      column: state.column.trim(),
      operator: state.operator,
      ...(typed === undefined ? {} : { value: typed }),
    });
    /** Writes the condition, with its value or none; says why it could not be. */
    const write = async (typed?: ValueInput) => {
      if (state.column.trim() === "") return t("chooseColumn");
      setWriting(true);
      try {
        const why = await inTurn(() =>
          onEdit({ kind: "where", ...part, ...place, condition: condition(typed) }),
        );
        if (why === undefined) {
          setAdded(count);
          refocus.current = true;
        }
        return why;
      } finally {
        setWriting(false);
      }
    };
    return (
      <div className="flex flex-col gap-2 rounded-md border border-dashed p-2">
        {state.into === "new" && (
          <p className="text-xs text-muted-foreground">
            {t("filter.newGroup", { word: DB_CONNECTIVES[OTHER[connective]] })}
          </p>
        )}
        <div className="flex items-center gap-2">
          {columns.length > 0 ? (
            <Select
              aria-label={t("column")}
              value={state.column}
              disabled={busy}
              wrapperClassName="w-full"
              onChange={(event) => setAdding({ ...state, column: event.target.value })}
            >
              {columns.map((column) => (
                <option key={column}>{column}</option>
              ))}
            </Select>
          ) : (
            <Input
              aria-label={t("column")}
              placeholder={t("column")}
              value={state.column}
              readOnly={busy}
              className="font-mono"
              onChange={(event) => setAdding({ ...state, column: event.target.value })}
            />
          )}
          <Select
            aria-label={t("comparison")}
            value={DB_SYMBOLS[state.operator]}
            disabled={busy}
            wrapperClassName="w-36"
            onChange={(event) =>
              setAdding({
                ...state,
                operator: operatorOf(event.target.value) ?? state.operator,
              })
            }
          >
            {symbols().map((symbol) => (
              <option key={symbol}>{symbol}</option>
            ))}
          </Select>
        </div>
        {NO_VALUE.has(state.operator) ? (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={disabled || busy}
            onClick={async () => {
              setError(undefined);
              try {
                setError(await write());
              } catch (failure) {
                console.error(failure);
                setError(writeFailed());
              }
            }}
          >
            {t("filter.addThis")}
          </Button>
        ) : (
          <ValueEditor
            // It opens on the control of the column chosen, whatever was typed for another.
            key={keyOfControl(expected, list)}
            label={`${state.column.trim() || t("column")} ${DB_SYMBOLS[state.operator]}`}
            value={undefined}
            expected={expected}
            list={list}
            names={names}
            inputFields={inputFields}
            hint={VALUE_HINTS[state.operator]}
            disabled={disabled || busy}
            complete={places.completeAt?.((typed) => ({
              kind: "where",
              ...part,
              ...place,
              condition: condition(typed),
            }))}
            onCommit={write}
          />
        )}
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => {
            setAdding(undefined);
            refocus.current = true;
          }}
        >
          {t("common:actions.cancel")}
        </Button>
      </div>
    );
  };
  // One condition on its way at a time: the buttons to add come back once it is written.
  const canAdd = !readOnly && adding === undefined;
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
        {t("filter.title")}
      </h3>
      <p className="-mt-1 text-xs text-muted-foreground">
        {writes
          ? t(operation === "delete" ? "filter.deletes" : "filter.updates")
          : operation === "list"
            ? t("filter.list")
            : operation === "count"
              ? t("filter.count")
              : operation === "sum"
                ? t("filter.sum")
                : t("filter.read")}
        {items.length > 1 && ` ${t("filter.levels")}`}
      </p>
      {/* An update added from the menu starts so: it changes no row before a column is given. */}
      {writes && items.length === 0 && "conditions" in where && (
        <p className="flex items-start gap-1.5 text-xs text-status-waiting">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {operation === "delete" ? t("filter.deletesAll") : t("filter.updatesAll")}
        </p>
      )}
      {holdsNoRow && first && !("connective" in first) && (
        <p className="text-xs text-muted-foreground">
          {t("filter.holdsNoRow", { column: first.column })}
        </p>
      )}
      {"code" in where ? (
        <InCode code={where.code} then={t("inCode.them")} />
      ) : (
        <>
          {items.map((item, at) => (
            <Fragment key={at}>
              {at > 0 && joiner(t("filter.link", { first: at, second: at + 1 }), connective)}
              {"connective" in item ? (
                <div
                  role="group"
                  aria-label={t("filter.group", { number: groupNumbers[at] })}
                  className="flex flex-col gap-2 rounded-md border border-l-4 border-l-primary/40 p-2"
                >
                  <span aria-hidden className="text-xs font-medium text-muted-foreground">
                    {t("filter.group", { number: groupNumbers[at] })}
                  </span>
                  {item.conditions.map((condition, index) => (
                    <Fragment key={index}>
                      {index > 0 &&
                        joiner(
                          t("filter.linkInGroup", {
                            first: index,
                            second: index + 1,
                            group: groupNumbers[at],
                          }),
                          item.connective,
                          at,
                        )}
                      {conditionRow(
                        condition,
                        index,
                        at,
                        !(lastOne && item.conditions.length === 1),
                      )}
                    </Fragment>
                  ))}
                  {adding?.into === at
                    ? addForm(adding)
                    : canAdd && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="self-start"
                          disabled={disabled || busy}
                          onClick={() => start(at)}
                        >
                          <Plus aria-hidden /> {t("filter.addToGroup")}
                        </Button>
                      )}
                </div>
              ) : (
                conditionRow(item, at, undefined, !lastOne)
              )}
            </Fragment>
          ))}
          {adding && (adding.into === undefined || adding.into === "new")
            ? addForm(adding)
            : canAdd && (
                <div className="flex flex-wrap gap-1">
                  <Button
                    ref={addButton}
                    variant="ghost"
                    size="sm"
                    disabled={disabled || busy}
                    onClick={() => start()}
                  >
                    <Plus aria-hidden /> {t("filter.add")}
                  </Button>
                  {items.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      title={t("filter.groupHint", { word: DB_CONNECTIVES[OTHER[connective]] })}
                      disabled={disabled || busy}
                      onClick={() => start("new")}
                    >
                      <Plus aria-hidden /> {t("filter.addGroup")}
                    </Button>
                  )}
                </div>
              )}
        </>
      )}
      <FieldError className="text-xs">{error}</FieldError>
    </section>
  );
}

/**
 * What a read, an update or a delete does when no row comes back: the run goes on, or fails with
 * a status and a message, as a Échouer does. Chosen, the failure starts with a status that says
 * it: 404 for a row not found or none to delete, 409 for a row an update could not change.
 */
function NoRowSettings({
  database,
  part,
  disabled,
  onEdit,
}: {
  database: DbOperation;
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const { noRow, operation } = database;
  // What the client of a route reads: the engine's own message is in English and says nothing of
  // the row (test of 2026-12-13, J20). Changed in « Message » below.
  const table = tableOfStep(database);
  const { label, go, status, message } =
    operation === "update"
      ? {
          label: t("noRow.update"),
          go: t("noRow.goOn"),
          status: 409,
          message: t("noRow.updateMessage", { table }),
        }
      : operation === "delete"
        ? {
            label: t("noRow.delete"),
            go: t("noRow.goOn"),
            status: 404,
            message: t("noRow.deleteMessage", { table }),
          }
        : {
            label: t("noRow.read"),
            go: operation === "list" ? t("noRow.goOnEmpty") : t("noRow.goOnWithout"),
            status: 404,
            message: t("noRow.readMessage", { table }),
          };
  return (
    <div className="flex flex-col gap-4">
      <SettingChoice
        label={label}
        value={noRow ? "fail" : "go"}
        options={[
          { value: "go", label: go },
          { value: "fail", label: t("kinds.fail") },
        ]}
        disabled={disabled}
        onChange={(next) =>
          onEdit({
            kind: "no-row",
            ...part,
            fail: next === "fail" ? { status, message } : undefined,
          })
        }
      />
      {noRow && (
        <>
          <SettingField
            label={t("fail.code")}
            value={noRow.status === undefined ? undefined : String(noRow.status)}
            asCode={noRow.asCode?.status}
            inputMode="numeric"
            hint={t("fail.statusHint")}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({ kind: "no-row", ...part, fail: { status: integer(next) } })
            }
          />
          <SettingField
            label={t("fail.message")}
            value={noRow.message}
            asCode={noRow.asCode?.message}
            disabled={disabled}
            onCommit={(next) => onEdit({ kind: "no-row", ...part, fail: { message: next } })}
          />
        </>
      )}
    </div>
  );
}

/**
 * The columns a read keeps of its row (F-tiroirs-donnees, « Champs gardés »): a box each, in the
 * order of its table, all of them by default (`select()`), each box written as it is checked.
 * A read keeps one at least: « Aucun » unchecks them here only, until one is checked again.
 */
function KeptFields({
  many,
  write: writes = false,
  kept,
  columns,
  types,
  part,
  readOnly,
  disabled,
  onEdit,
}: {
  /** A read of rows: each of them has these columns. */
  many: boolean;
  /**
   * A write that gives its rows back (`returning`, « Champs rendus »): the same boxes, written in
   * its `returning` (ADR 0019).
   */
  write?: boolean;
  kept: DbOperation["kept"];
  /** The columns of its table, as the index knows them: none when it does not. */
  columns: readonly string[];
  /** The type of each, by name: `uuid`. */
  types: Readonly<Record<string, string>>;
  part: PartAt;
  readOnly: boolean;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [error, setError] = useState<string>();
  // « Aucun »: nothing checked, nothing written yet.
  const [none, setNone] = useState(false);
  // What is being written, shown until the code is read again with it: no box flashes back.
  const key = JSON.stringify(kept ?? null);
  const [pending, setPending] = useState<readonly string[]>();
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setPending(undefined);
    setNone(false);
  }
  if (kept && "code" in kept) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {writes ? t("kept.returned") : t("kept.kept")}
        </span>
        <InCode code={kept.code} then={t("inCode.them")} />
      </div>
    );
  }
  // The columns the code keeps that the index does not know are shown too, after the others.
  const shown = [...columns, ...(kept ?? []).filter((column) => !columns.includes(column))];
  const checked = new Set(pending ?? (none ? [] : (kept ?? columns)));
  const locked = readOnly || disabled || pending !== undefined;
  const write = async (next: readonly string[]) => {
    // All the columns of the table: `select()`, as the generator writes it.
    const all =
      columns.length > 0 &&
      columns.every((column) => next.includes(column)) &&
      next.every((column) => columns.includes(column));
    // What the code keeps already: nothing to write, and no write to wait for.
    const current = kept ?? columns;
    const same =
      next.length === current.length && next.every((column, at) => current[at] === column);
    if (same || (all && kept === undefined)) {
      setNone(false);
      return;
    }
    setError(undefined);
    setPending(next);
    const why = await onEdit({ kind: "kept", ...part, columns: all ? undefined : next });
    if (why !== undefined) {
      setPending(undefined);
      setError(why);
    }
  };
  const toggle = (column: string, on: boolean) => {
    const next = shown.filter((other) => (other === column ? on : checked.has(other)));
    if (next.length === 0) {
      setNone(true);
      return;
    }
    void write(next);
  };
  const shape = shown
    .filter((column) => checked.has(column))
    .map((column) => (types[column] ? `${column}: ${types[column]}` : column));
  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-shape`}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-center gap-2">
        <span id={`${id}-label`} className="text-xs font-medium text-muted-foreground">
          {writes ? t("kept.returned") : t("kept.kept")}
        </span>
        {!readOnly && shown.length > 0 && (
          <span className="ml-auto flex items-center gap-1">
            <Button
              variant="link"
              size="xs"
              disabled={locked || (kept === undefined && !none)}
              onClick={() => void write(columns)}
            >
              {t("kept.all")}
            </Button>
            <Button
              variant="link"
              size="xs"
              disabled={locked || none}
              onClick={() => setNone(true)}
            >
              {t("kept.none")}
            </Button>
          </span>
        )}
      </div>
      {shown.length > 0 ? (
        <ul className="flex flex-col">
          {shown.map((column) => (
            <li key={column}>
              <label className="flex min-h-6 cursor-pointer items-center gap-2 font-mono text-sm has-disabled:cursor-default">
                <Checkbox
                  checked={checked.has(column)}
                  disabled={locked}
                  onChange={(event) => toggle(column, event.target.checked)}
                />
                {column}
                {types[column] && (
                  <span className="text-xs text-muted-foreground">{types[column]}</span>
                )}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("kept.unknown")}</p>
      )}
      <p id={`${id}-shape`} className="text-xs text-muted-foreground">
        {shape.length > 0 ? (
          <>
            <Trans
              t={t}
              i18nKey={many ? "kept.eachRow" : "kept.oneRow"}
              values={{ shape: `{ ${shape.join(", ")} }` }}
              components={{ code: <code className="font-mono text-foreground" /> }}
            />
          </>
        ) : writes ? (
          t("kept.noneReturned")
        ) : (
          t("kept.noneKept")
        )}
      </p>
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}

/**
 * What a step that reads or writes the database does (F-tiroirs-donnees): its table, the
 * conditions a row must meet, the columns it writes, what it does when no row comes back, and
 * the columns a read keeps.
 */
function DatabaseValues({
  database,
  transaction,
  columns,
  columnType,
  types,
  facts,
  tables,
  part,
  names,
  inputFields,
  readOnly,
  disabled,
  places,
  onEdit,
}: {
  database: DbOperation;
  /** Whether its method is a transaction: its writes and its emissions leave together. */
  transaction: boolean;
  columns: readonly string[];
  /** What a value of a column is, by its name, when the index reads it: its control (P15). */
  columnType?: ((column: string) => ValueType | undefined) | undefined;
  /** The type of each column, by name. */
  types: Readonly<Record<string, string>>;
  /** What an insert must give each column, by name. */
  facts: Readonly<Record<string, ColumnFacts>>;
  /** The tables it can name instead; read only without them. */
  tables: readonly KnownTable[] | undefined;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  readOnly: boolean;
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const insert = database.operation === "insert";
  const writes = insert || database.operation === "update" || database.operation === "delete";
  // A count or a total gives a number, whatever the rows: no row to keep, no failure for want of one.
  const aggregate = database.operation === "count" || database.operation === "sum";
  const table = tableOfStep(database);
  const written =
    database.values && "fields" in database.values
      ? database.values.fields.map((field) => field.name)
      : [];
  const missing = insert
    ? columns.filter((column) => facts[column]?.required && !written.includes(column))
    : [];
  // Its own table among them, or none: one the index does not know stays as the code names it.
  const choices =
    tables && tables.length > 1 && tables.some((known) => known.local === database.table.local)
      ? tables
      : undefined;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {choices ? (
          // Picked in the list, written at once: its query names it, the old one is no longer
          // imported when nothing reads it.
          <ChoiceSelect
            label={t("table")}
            value={table}
            options={choices.map((choice) => choice.name)}
            disabled={disabled}
            className="w-48"
            tone={() => "font-mono"}
            onChoose={(name) => {
              const next = choices.find((choice) => choice.name === name);
              if (!next) return Promise.resolve(undefined);
              return onEdit({
                kind: "table",
                ...part,
                table: { local: next.local, from: next.from },
                name: next.name,
                columns: next.columns,
              });
            }}
          />
        ) : (
          <>
            <span className="text-xs font-medium text-muted-foreground">{t("table")}</span>
            <span className="font-mono text-sm">{table}</span>
          </>
        )}
        {transaction && writes && (
          <p className="text-xs text-muted-foreground">{t("transactionHint")}</p>
        )}
      </div>
      {database.operation === "sum" && (
        // The columns of numbers of its table; one written otherwise shows as the code names it.
        <ChoiceSelect
          label={t("summed")}
          value={database.summed}
          options={tables?.find((known) => known.local === database.table.local)?.numbers ?? []}
          disabled={disabled || readOnly}
          className="w-48"
          tone={() => "font-mono"}
          onChoose={(column) => onEdit({ kind: "summed", ...part, column })}
        />
      )}
      {database.where && (
        <WhereEditor
          where={database.where}
          operation={database.operation}
          columns={columns}
          columnType={columnType}
          part={part}
          names={names}
          inputFields={inputFields}
          readOnly={readOnly}
          disabled={disabled}
          places={places}
          onEdit={onEdit}
        />
      )}
      {database.values && (
        <FieldsEditor
          label={t("columnValues")}
          fields={database.values}
          known={columns}
          startEmpty
          suggest={insert ? insertSuggestions(facts) : undefined}
          // Written, a column its table does not have failed only in the Code view.
          refuse={
            columns.length === 0
              ? undefined
              : (name) =>
                  columns.includes(name) ? undefined : t("noColumn", { table, column: name })
          }
          fieldOf={columnType}
          words={COLUMN_WORDS}
          hint={insert ? <InsertHint missing={missing} /> : undefined}
          names={names}
          inputFields={inputFields}
          readOnly={readOnly}
          disabled={disabled}
          {...fieldsPlaced(places, part, "values")}
          onSet={(name, value) => onEdit({ kind: "field", ...part, in: "values", name, value })}
        />
      )}
      {database.operation === "list" && (
        <SettingField
          label={t("limit.label")}
          value={database.limit === undefined ? undefined : String(database.limit)}
          placeholder={t("limit.all")}
          inputMode="numeric"
          hint={t("limit.hint")}
          disabled={disabled || readOnly}
          onCommit={(next) =>
            onEdit({ kind: "limit", ...part, limit: next === "" ? undefined : integer(next) })
          }
        />
      )}
      {!insert && !aggregate && (
        <NoRowSettings database={database} part={part} disabled={disabled} onEdit={onEdit} />
      )}
      {aggregate && (
        <p className="text-xs text-muted-foreground">
          {database.operation === "count" ? t("givesCount") : t("givesTotal")}
        </p>
      )}
      {database.returned !== undefined && (
        <KeptFields
          key={part.at}
          many={database.operation !== "insert"}
          write
          kept={database.returned === "all" ? undefined : database.returned}
          columns={columns}
          types={types}
          part={part}
          readOnly={readOnly}
          disabled={disabled}
          onEdit={onEdit}
        />
      )}
      {(database.operation === "read" || database.operation === "list") && (
        <KeptFields
          key={part.at}
          many={database.operation === "list"}
          kept={database.kept}
          columns={columns}
          types={types}
          part={part}
          readOnly={readOnly}
          disabled={disabled}
          onEdit={onEdit}
        />
      )}
    </div>
  );
}

/**
 * Where the values of a part read their names: an HTTP step's call, a database step's query (its
 * method's parameters), or the part itself.
 */
const placeOfValues = (node: OutlineNode) =>
  node.kind === "step" && node.request
    ? node.request.at.from
    : node.kind === "step" && node.database
      ? node.database.at.from
      : node.at.from;

/**
 * Whether the drawer writes values for this part. Not the condition of an if that calls a step
 * (`await this.isPaid()`) or a function: written over, the call would go with it; the drawer
 * shows it as it is.
 */
export const hasValues = (node: OutlineNode) =>
  (node.kind === "if" && node.test !== undefined && node.checks.length === 0 && !node.calls) ||
  node.kind === "emit" ||
  node.kind === "wait" ||
  (node.kind === "step" &&
    ((node.request !== undefined && !node.calls) ||
      node.inputs !== undefined ||
      node.database !== undefined));

/** The values of a part, as fields of its drawer; none for a part that has none. */
export function PartValues({
  node,
  part,
  context,
  readOnly,
  disabled,
  onEdit,
  queryCode,
}: {
  node: OutlineNode;
  part: PartAt;
  context: ValuesContext;
  /** Read only: shown, no field added nor taken off, nothing written. */
  readOnly: boolean;
  /** Nothing written: read only, or a merge on its way, which keeps what is typed. */
  disabled: boolean;
  onEdit: MakeEdit;
  /** The code of a database step's method, shown in place of the form of its query. */
  queryCode?: ReactNode;
}) {
  const { t } = useTranslation("parts");
  const offset = placeOfValues(node);
  // The inputs of a step are given where it is called; an HTTP step's request and a database
  // step's query read the names of its method, its parameters among them, and what run has at
  // its call, which the writer passes to it (test of 2026-12-13, J13). Not a step that undoes
  // another: the engine calls it.
  const call = node.at.from;
  const passedFrom = call === offset || part.undo ? undefined : call;
  const names = useMemo(() => context.namesAt(offset, passedFrom), [context, offset, passedFrom]);
  const callNames = useMemo(
    () => (call === offset ? names : context.namesAt(call)),
    [context, names, call, offset],
  );
  const { inputFields } = context;
  if (!hasValues(node)) return null;
  switch (node.kind) {
    case "if":
      return node.test ? (
        <ValueEditor
          label={t("drawer.condition")}
          value={node.test}
          names={names}
          inputFields={inputFields}
          hint={t("conditionHint")}
          disabled={disabled}
          {...placed(context, (value) => ({ kind: "condition", ...part, value }))}
          onCommit={(value) => onEdit({ kind: "condition", ...part, value })}
        />
      ) : null;
    case "emit":
      return (
        <FieldsOrJson
          label={t("payload")}
          written={node.payload}
          words={WHOLE_WORDS.payload}
          editor={{
            known: context.eventFields(node),
            fieldOf: (name) => context.eventField?.(node, name),
            names,
            inputFields,
            readOnly,
            disabled,
            ...fieldsPlaced(context, part, "payload"),
            onSet: (name, value) => onEdit({ kind: "field", ...part, in: "payload", name, value }),
          }}
          complete={context.completeAt?.((value) => ({
            kind: "whole",
            ...part,
            in: "payload",
            value,
          }))}
          onWrite={(value) => onEdit({ kind: "whole", ...part, in: "payload", value })}
        />
      );
    case "wait":
      return (
        <FieldsOrJson
          label={t("match.label")}
          written={node.match}
          words={WHOLE_WORDS.match}
          editor={{
            known: context.eventFields(node),
            fieldOf: (name) => context.eventField?.(node, name),
            names,
            inputFields,
            hint: t("match.hint"),
            readOnly,
            disabled,
            ...fieldsPlaced(context, part, "match"),
            onSet: (name, value) => onEdit({ kind: "field", ...part, in: "match", name, value }),
          }}
          complete={context.completeAt?.((value) => ({
            kind: "whole",
            ...part,
            in: "match",
            value,
          }))}
          onWrite={(value) => onEdit({ kind: "whole", ...part, in: "match", value })}
        />
      );
    case "step":
      return (
        <>
          {node.inputs && (
            <CallInputs
              inputs={node.inputs}
              ofFunction={node.calls !== undefined}
              part={part}
              names={callNames}
              inputFields={inputFields}
              disabled={disabled}
              places={context}
              onEdit={onEdit}
            />
          )}
          {node.request && !node.calls && (
            <RequestValues
              request={node.request}
              part={part}
              names={names}
              inputFields={inputFields}
              readOnly={readOnly}
              disabled={disabled}
              places={context}
              onEdit={onEdit}
            />
          )}
          {node.database &&
            (queryCode ?? (
              <DatabaseValues
                database={node.database}
                transaction={node.does === "transaction"}
                columns={context.tableColumns(node)}
                columnType={context.columnType && ((column) => context.columnType?.(node, column))}
                types={context.tableTypes?.(node) ?? {}}
                facts={context.tableFacts?.(node) ?? {}}
                tables={context.tables}
                part={part}
                names={names}
                inputFields={inputFields}
                readOnly={readOnly}
                disabled={disabled}
                places={context}
                onEdit={onEdit}
              />
            ))}
        </>
      );
    default:
      return null;
  }
}
