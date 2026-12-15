import { Popover } from "@base-ui/react/popover";
import {
  constraintsOf,
  type FieldConstraints,
  type SchemaField,
  UNIQUE_TYPES,
} from "@repo/element-index";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { CodeRules, type EditRule } from "#src/components/code-rules";
import {
  ChoiceSelect,
  integer,
  SettingField,
  usePendingChoice,
} from "#src/components/organigram/part-settings";
import { Checkbox } from "#src/components/ui/checkbox";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";

// The popover « Contraintes · <champ> » of G3: the constraints of a field by its type, each
// written in its zod by the writer of zod (element-index) when its field is left, on Entrée, or
// when it is chosen, as the settings of a drawer are. Its rules in code follow (code-rules.tsx),
// and the zod the field is now closes it.

/** Writes the constraints of a field in its file: why it could not, or nothing. */
export type Constrain = (
  field: SchemaField,
  constraints: FieldConstraints,
) => Promise<string | undefined>;

/**
 * Whether the popover sets anything on a field: the constraints of its type, or of its list; with
 * `rules`, a rule in code too, which any field the reader reads takes.
 */
export function constrainable(field: SchemaField, rules = false) {
  return (
    (rules && field.type !== "code") ||
    field.type === "text" ||
    field.type === "number" ||
    field.type === "date" ||
    (field.type === "enum" && field.values !== undefined) ||
    field.array === true
  );
}

/** The formats the popover offers, in its words, then what the reader says of each. */
const FORMATS = ["email", "url", "uuid", "date", "datetime", "ip"] as const;
const FORMAT_LABELS: Record<string, string> = wordsOf(FORMATS, (format) =>
  i18n.t(`fields:constraints.formats.${format}`),
);
const noFormat = () => i18n.t("fields:constraints.noFormat");

/** A format in the words of the popover; another keeps its zod name, as the code writes it. */
const formatLabel = (format: string | undefined) =>
  format === undefined ? noFormat() : (FORMAT_LABELS[format] ?? format);

/** A number as typed, a comma for its decimals too: NaN, which the writer refuses, if it is none. */
export const numberTyped = (text: string) =>
  text === "" ? undefined : Number(text.replace(",", "."));

/** A count as typed: NaN, which the writer refuses, if it is no whole number. */
export const countTyped = (text: string) => (text === "" ? undefined : integer(text));

/** The pattern as code: what is typed without its slashes gets them. */
export const patternTyped = (text: string) =>
  text === "" ? undefined : text.startsWith("/") ? text : `/${text}/`;

/** The constraints without `key`, then with `value` for it when there is one. */
export function withValue<Key extends keyof FieldConstraints>(
  constraints: FieldConstraints,
  key: Key,
  value: FieldConstraints[Key] | undefined,
): FieldConstraints {
  const { [key]: _old, ...rest } = constraints;
  return value === undefined ? rest : { ...rest, [key]: value };
}

/** The constraints with `value` for `key` of their list; without the list when it has none left. */
export function withItem<Key extends keyof NonNullable<FieldConstraints["items"]>>(
  constraints: FieldConstraints,
  key: Key,
  value: NonNullable<FieldConstraints["items"]>[Key] | undefined,
): FieldConstraints {
  const { [key]: _old, ...rest } = constraints.items ?? {};
  const next = value === undefined ? rest : { ...rest, [key]: value };
  return withValue(constraints, "items", Object.keys(next).length > 0 ? next : undefined);
}

/** A constraint that is there or not (« Entier »): a checkbox, written when it changes. */
export function CheckboxSetting({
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
        <Checkbox
          checked={choice}
          disabled={disabled}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => choose(event.target.checked)}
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
  const { t } = useTranslation("fields");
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
      setTwice(t("constraints.uniqueValues"));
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
        {t("constraints.values")}
      </span>
      <ul className="flex flex-wrap gap-1">
        {shown.map((value) => (
          <li
            key={value}
            className="inline-flex h-6 items-center gap-0.5 rounded-md border bg-muted pr-0.5 pl-1.5 font-mono text-[11px]"
          >
            {value}
            <IconButton
              label={t("removeValue", { value })}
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
          aria-label={t("constraints.addValue")}
          placeholder={t("constraints.addValue")}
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
          label={t("constraints.addTheValue")}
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
export function Bounds({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2">{children}</div>;
}

/** What the popover sets on a field, by its type, then its list, its rules in code, its zod. */
function ConstraintsForm({
  field,
  disabled,
  onConstrain,
  onRule,
}: {
  field: SchemaField;
  disabled: boolean;
  onConstrain: Constrain;
  onRule: EditRule | undefined;
}) {
  const { t } = useTranslation("fields");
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
              label={t("constraints.min")}
              value={field.min && String(field.min.value)}
              hint={strict("min")}
              mono
              disabled={disabled}
              onCommit={bound("min")}
            />
            <SettingField
              label={t("constraints.max")}
              value={field.max && String(field.max.value)}
              hint={strict("max")}
              mono
              disabled={disabled}
              onCommit={bound("max")}
            />
          </Bounds>
          <CheckboxSetting
            label={t("constraints.whole")}
            checked={field.int === true}
            disabled={disabled}
            onChoose={(int) =>
              write((current) => withValue(current, "int", int ? true : undefined))
            }
          />
          <SettingField
            label={t("constraints.multipleOf")}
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
              label={t("constraints.minLength")}
              value={field.min && String(field.min.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={length("min")}
            />
            <SettingField
              label={t("constraints.maxLength")}
              value={field.max && String(field.max.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={length("max")}
            />
          </Bounds>
          <ChoiceSelect
            label={t("constraints.format")}
            value={formatLabel(field.format)}
            options={[noFormat(), ...FORMATS.map(formatLabel)]}
            disabled={disabled}
            onChoose={(label) =>
              write((current) =>
                withValue(
                  current,
                  "format",
                  // A format the popover does not offer keeps its zod name, its label.
                  FORMATS.find((each) => formatLabel(each) === label) ??
                    (label === noFormat() ? undefined : label),
                ),
              )
            }
          />
          <SettingField
            label={t("constraints.pattern")}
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
            label={t("constraints.after")}
            value={field.after}
            placeholder="2026-01-31"
            mono
            disabled={disabled}
            onCommit={date("after")}
          />
          <SettingField
            label={t("constraints.before")}
            value={field.before}
            placeholder="2026-12-31"
            mono
            disabled={disabled}
            onCommit={date("before")}
          />
          <p className="text-xs text-muted-foreground">
            <Trans
              t={t}
              i18nKey="constraints.datesIncludedZone"
              values={{ date: "2026-01-31T09:00:00Z" }}
              components={{ date: <span className="font-mono whitespace-nowrap" /> }}
            />
          </p>
        </>
      )}
      {field.type === "enum" && field.values && (
        <Values values={field.values} disabled={disabled} write={write} />
      )}
      {field.array && (
        <Bounds>
          <SettingField
            label={t("constraints.minItems")}
            value={field.items?.min === undefined ? undefined : String(field.items.min)}
            mono
            inputMode="numeric"
            disabled={disabled}
            onCommit={items("min")}
          />
          <SettingField
            label={t("constraints.maxItems")}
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
          label={t("constraints.unique")}
          checked={field.items?.unique === true}
          disabled={disabled}
          onChoose={(unique) =>
            write((current) => withItem(current, "unique", unique ? true : undefined))
          }
        />
      )}
      <CodeRules
        label={t("rules.inCode")}
        addLabel={t("rules.addInCode")}
        newLabel={t("rules.newInCode")}
        rules={field.rules}
        disabled={disabled}
        onRule={onRule}
        onAdd={
          onRule &&
          ((check) =>
            onRule({
              kind: "rule-add",
              on: { at: field.at.from, code: field.code },
              check,
              message: "",
            }))
        }
      />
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
  onRule,
}: {
  field: SchemaField;
  disabled: boolean;
  onConstrain: Constrain;
  /** Changes, takes off and adds its rules in code; without it, they are read only. */
  onRule?: EditRule | undefined;
}) {
  const { t } = useTranslation("fields");
  const name = `${field.parent === undefined ? "" : `${field.parent}.`}${field.name}`;
  return (
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton label={t("constraints.of", { name })} className="size-6 shrink-0">
            <SlidersHorizontal className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={t("constraints.title", { name })}
        className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        <h3 className="text-sm font-semibold">
          <Trans
            t={t}
            i18nKey="constraints.titleOf"
            values={{ name }}
            components={{ name: <span className="font-mono" /> }}
          />
        </h3>
        <ConstraintsForm
          field={field}
          disabled={disabled}
          onConstrain={onConstrain}
          onRule={onRule}
        />
        <p className="font-mono text-[11px] break-all text-muted-foreground">
          {t("constraints.code", { code: field.code })}
        </p>
      </PopoverPopup>
    </PopoverRoot>
  );
}
