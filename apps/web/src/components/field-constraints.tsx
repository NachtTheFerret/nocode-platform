import { Popover } from "@base-ui/react/popover";
import {
  constraintsOf,
  type FieldConstraints,
  type SchemaField,
  UNIQUE_TYPES,
} from "@repo/element-index";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";

import {
  ChoiceSelect,
  integer,
  SettingField,
  usePendingChoice,
} from "#src/components/organigram/part-settings";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";

// The popover « Contraintes · <champ> » of G3: the constraints of a field by its type, each
// written in its zod by the writer of zod (element-index) when its field is left, on Entrée, or
// when it is chosen, as the settings of a drawer are. The rules in code show as they are written,
// and the zod the field is now closes it.

/** Writes the constraints of a field in its file: why it could not, or nothing. */
export type Constrain = (
  field: SchemaField,
  constraints: FieldConstraints,
) => Promise<string | undefined>;

/** Whether the popover sets anything on a field: the constraints of its type, or of its list. */
export function constrainable(field: SchemaField) {
  return (
    field.type === "text" ||
    field.type === "number" ||
    field.type === "date" ||
    (field.type === "enum" && field.values !== undefined) ||
    field.array === true
  );
}

/** The formats the popover offers, in its words, then what the reader says of each. */
const FORMATS: readonly (readonly [label: string, format: string | undefined])[] = [
  ["Aucun", undefined],
  ["Email", "email"],
  ["URL", "url"],
  ["UUID", "uuid"],
  ["Date", "date"],
  ["Date et heure", "datetime"],
  ["IP", "ip"],
];

/** A format in the words of the popover; another keeps its zod name, as the code writes it. */
const formatLabel = (format: string | undefined) =>
  FORMATS.find(([, each]) => each === format)?.[0] ?? format ?? "Aucun";

/** A number as typed, a comma for its decimals too: NaN, which the writer refuses, if it is none. */
const numberTyped = (text: string) => (text === "" ? undefined : Number(text.replace(",", ".")));

/** A count as typed: NaN, which the writer refuses, if it is no whole number. */
const countTyped = (text: string) => (text === "" ? undefined : integer(text));

/** The pattern as code: what is typed without its slashes gets them. */
const patternTyped = (text: string) =>
  text === "" ? undefined : text.startsWith("/") ? text : `/${text}/`;

/** The constraints without `key`, then with `value` for it when there is one. */
function withValue<Key extends keyof FieldConstraints>(
  constraints: FieldConstraints,
  key: Key,
  value: FieldConstraints[Key] | undefined,
): FieldConstraints {
  const { [key]: _old, ...rest } = constraints;
  return value === undefined ? rest : { ...rest, [key]: value };
}

/** The constraints with `value` for `key` of their list; without the list when it has none left. */
function withItem<Key extends keyof NonNullable<FieldConstraints["items"]>>(
  constraints: FieldConstraints,
  key: Key,
  value: NonNullable<FieldConstraints["items"]>[Key] | undefined,
): FieldConstraints {
  const { [key]: _old, ...rest } = constraints.items ?? {};
  const next = value === undefined ? rest : { ...rest, [key]: value };
  return withValue(constraints, "items", Object.keys(next).length > 0 ? next : undefined);
}

/** A constraint that is there or not (« Entier »): a checkbox, written when it changes. */
function CheckboxSetting({
  label,
  checked,
  disabled,
  onChoose,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChoose: (checked: boolean) => Promise<string | undefined>;
}) {
  const id = useId();
  const { choice, error, choose } = usePendingChoice(checked, onChoose);
  return (
    <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
      <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm has-disabled:cursor-default">
        <input
          type="checkbox"
          checked={choice}
          disabled={disabled}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => choose(event.target.checked)}
          className="size-4 shrink-0 accent-primary"
        />
        {label}
      </label>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** The values of a list of values: chips that go, and a field that adds one. */
function Values({
  values,
  disabled,
  write,
}: {
  values: readonly string[];
  disabled: boolean;
  write: (change: (current: FieldConstraints) => FieldConstraints) => Promise<string | undefined>;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  // A value the list has already: said here, the writer would refuse it too.
  const [twice, setTwice] = useState<string>();
  // The list as one choice: shown at once, and until the code reads it.
  const { choice, error, choose } = usePendingChoice(JSON.stringify(values), (next) =>
    write((current) => ({ ...current, values: JSON.parse(next) as string[] })),
  );
  const shown = JSON.parse(choice) as string[];
  const add = (event: FormEvent) => {
    event.preventDefault();
    const value = draft.trim();
    if (value === "") return;
    if (shown.includes(value)) {
      setTwice("Chaque valeur de la liste est unique.");
      return;
    }
    choose(JSON.stringify([...shown, value]));
    setDraft("");
  };
  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      className="flex flex-col gap-1.5"
      data-invalid={(error ?? twice) ? true : undefined}
    >
      <span id={`${id}-label`} className="text-xs font-medium text-muted-foreground">
        Valeurs
      </span>
      <ul className="flex flex-wrap gap-1">
        {shown.map((value) => (
          <li
            key={value}
            className="inline-flex h-6 items-center gap-0.5 rounded-md border bg-muted pr-0.5 pl-1.5 font-mono text-[11px]"
          >
            {value}
            <IconButton
              label={`Retirer ${value}`}
              disabled={disabled}
              className="size-5"
              onClick={() => choose(JSON.stringify(shown.filter((each) => each !== value)))}
            >
              <X />
            </IconButton>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex gap-1.5">
        <Input
          aria-label="Ajouter une valeur"
          placeholder="Ajouter une valeur"
          value={draft}
          disabled={disabled}
          aria-describedby={(error ?? twice) ? `${id}-error` : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            setTwice(undefined);
          }}
          className="h-7 font-mono text-xs"
        />
        <IconButton
          type="submit"
          label="Ajouter la valeur"
          variant="outline"
          size="icon-sm"
          disabled={disabled || draft.trim() === ""}
        >
          <Plus />
        </IconButton>
      </form>
      <FieldError id={`${id}-error`} className="text-xs">
        {error ?? twice}
      </FieldError>
    </div>
  );
}

/** Two bounds side by side: « Minimum » and « Maximum », of a value, a length, a list. */
function Bounds({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2">{children}</div>;
}

/** What the popover sets on a field, by its type, then its list, its rules in code, its zod. */
function ConstraintsForm({
  field,
  disabled,
  onConstrain,
}: {
  field: SchemaField;
  disabled: boolean;
  onConstrain: Constrain;
}) {
  // From the field as last read: a constraint written meanwhile is in it.
  const write = (change: (current: FieldConstraints) => FieldConstraints) =>
    onConstrain(field, change(constraintsOf(field)));
  const bound = (side: "min" | "max") => (text: string) => {
    const value = numberTyped(text);
    return write((current) =>
      withValue(current, side, value === undefined ? undefined : { value }),
    );
  };
  const length = (side: "min" | "max") => (text: string) => {
    const value = countTyped(text);
    return write((current) =>
      withValue(current, side, value === undefined ? undefined : { value }),
    );
  };
  const items = (side: "min" | "max") => (text: string) =>
    write((current) => withItem(current, side, countTyped(text)));
  // A date as typed: the writer says one it cannot write.
  const date = (side: "after" | "before") => (text: string) =>
    write((current) => withValue(current, side, text.trim() === "" ? undefined : text.trim()));
  // A strict bound reads as its value; one typed is inclusive.
  const strict = (side: "min" | "max") =>
    field[side]?.exclusive ? (side === "min" ? "Exclu (>)" : "Exclu (<)") : undefined;
  return (
    <>
      {field.type === "number" && (
        <>
          <Bounds>
            <SettingField
              label="Minimum"
              value={field.min && String(field.min.value)}
              hint={strict("min")}
              mono
              disabled={disabled}
              onCommit={bound("min")}
            />
            <SettingField
              label="Maximum"
              value={field.max && String(field.max.value)}
              hint={strict("max")}
              mono
              disabled={disabled}
              onCommit={bound("max")}
            />
          </Bounds>
          <CheckboxSetting
            label="Entier"
            checked={field.int === true}
            disabled={disabled}
            onChoose={(int) =>
              write((current) => withValue(current, "int", int ? true : undefined))
            }
          />
          <SettingField
            label="Multiple de"
            value={field.multipleOf === undefined ? undefined : String(field.multipleOf)}
            mono
            disabled={disabled}
            onCommit={(text) =>
              write((current) => withValue(current, "multipleOf", numberTyped(text)))
            }
          />
        </>
      )}
      {field.type === "text" && (
        <>
          <Bounds>
            <SettingField
              label="Longueur min."
              value={field.min && String(field.min.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={length("min")}
            />
            <SettingField
              label="Longueur max."
              value={field.max && String(field.max.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={length("max")}
            />
          </Bounds>
          <ChoiceSelect
            label="Format"
            value={formatLabel(field.format)}
            options={FORMATS.map(([label]) => label)}
            disabled={disabled}
            onChoose={(label) =>
              write((current) =>
                withValue(
                  current,
                  "format",
                  // A format the popover does not offer keeps its zod name, its label.
                  FORMATS.find(([each]) => each === label)?.[1] ??
                    (label === "Aucun" ? undefined : label),
                ),
              )
            }
          />
          <SettingField
            label="Motif"
            value={field.pattern}
            placeholder="/^[A-Z]{3}$/"
            mono
            disabled={disabled}
            onCommit={(text) =>
              write((current) => withValue(current, "pattern", patternTyped(text)))
            }
          />
        </>
      )}
      {/* One under the other: a moment with its offset is wider than half the popover. */}
      {field.type === "date" && (
        <>
          <SettingField
            label="Après"
            value={field.after}
            placeholder="2026-01-31"
            mono
            disabled={disabled}
            onCommit={date("after")}
          />
          <SettingField
            label="Avant"
            value={field.before}
            placeholder="2026-12-31"
            mono
            disabled={disabled}
            onCommit={date("before")}
          />
          <p className="text-xs text-muted-foreground">
            Dates incluses. Un moment s'écrit avec son fuseau :{" "}
            <span className="font-mono whitespace-nowrap">2026-01-31T09:00:00Z</span>.
          </p>
        </>
      )}
      {field.type === "enum" && field.values && (
        <Values values={field.values} disabled={disabled} write={write} />
      )}
      {field.array && (
        <Bounds>
          <SettingField
            label="Éléments min."
            value={field.items?.min === undefined ? undefined : String(field.items.min)}
            mono
            inputMode="numeric"
            disabled={disabled}
            onCommit={items("min")}
          />
          <SettingField
            label="Éléments max."
            value={field.items?.max === undefined ? undefined : String(field.items.max)}
            mono
            inputMode="numeric"
            disabled={disabled}
            onCommit={items("max")}
          />
        </Bounds>
      )}
      {/* `new Set` tells two dates or two objects apart even when they hold the same. */}
      {field.array && UNIQUE_TYPES.has(field.type) && (
        <CheckboxSetting
          label="Sans doublon"
          checked={field.items?.unique === true}
          disabled={disabled}
          onChoose={(unique) =>
            write((current) => withItem(current, "unique", unique ? true : undefined))
          }
        />
      )}
      {field.rules && (
        <section aria-label="Contraintes en code" className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Contraintes en code</span>
          <ul className="flex flex-col gap-1">
            {field.rules.map((rule, index) => (
              <li
                // oxlint-disable-next-line react/no-array-index-key -- two rules may share a method
                key={index}
                className="flex flex-col gap-0.5 rounded-md border bg-muted/50 px-2 py-1"
              >
                <span className="text-xs">{rule.name}</span>
                <code className="font-mono text-xs break-all text-muted-foreground">
                  {rule.code}
                </code>
              </li>
            ))}
          </ul>
          <span className="text-xs text-muted-foreground">Elles se changent dans la vue Code.</span>
        </section>
      )}
    </>
  );
}

/**
 * The button of a field's constraints, after its chips (24×24, SlidersHorizontal), and the
 * popover « Contraintes · <champ> » it opens.
 */
export function ConstraintsButton({
  field,
  disabled,
  onConstrain,
}: {
  field: SchemaField;
  disabled: boolean;
  onConstrain: Constrain;
}) {
  const name = `${field.parent === undefined ? "" : `${field.parent}.`}${field.name}`;
  return (
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton label={`Contraintes de ${name}`} className="size-6 shrink-0">
            <SlidersHorizontal className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={`Contraintes · ${name}`}
        className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        <h3 className="text-sm font-semibold">
          Contraintes · <span className="font-mono">{name}</span>
        </h3>
        <ConstraintsForm field={field} disabled={disabled} onConstrain={onConstrain} />
        <p className="font-mono text-[11px] break-all text-muted-foreground">
          Dans le code : {field.code}
        </p>
      </PopoverPopup>
    </PopoverRoot>
  );
}
