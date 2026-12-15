import { Popover } from "@base-ui/react/popover";
import {
  type ColumnConstraints,
  constraintKeysOf,
  constraintKindOf,
  type TableColumn,
} from "@repo/element-index";
import { SlidersHorizontal } from "lucide-react";
import { useTranslation, Trans } from "react-i18next";

import {
  Bounds,
  CheckboxSetting,
  countTyped,
  numberTyped,
  patternTyped,
  withItem,
  withValue,
} from "#src/components/field-constraints";
import { type Chip, range } from "#src/components/field-table";
import { SettingField } from "#src/components/organigram/part-settings";
import { IconButton } from "#src/components/ui/icon-button";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { i18n } from "#src/i18n/i18n";
import { formatCount } from "#src/lib/format";

// The popover « Contraintes · <colonne> » of a table's form (gardening test of 2026-12-13, J23):
// the constraints of a field (G3) on a column, those its type takes, written by element-index as
// checks of its table, and « Sans doublon » as `.unique()`. The database meets them at every
// write, a step, the tab Données or the API alike, where a field's are met by one input only.

/**
 * Writes the constraints of a column, composed from those it said (`from`): why it could not, or
 * nothing.
 */
export type ConstrainColumn = (
  constraints: ColumnConstraints,
  from: ColumnConstraints,
) => Promise<string | undefined>;

/** The constraints of a column as chips, in the order of the popover, its unique values last. */
export function columnChipsOf(column: TableColumn): Chip[] {
  const chips: Chip[] = [];
  const { min, max, multipleOf, pattern, after, before, items } = column.constraints ?? {};
  if (constraintKindOf(column) === "text") {
    const length = range(min?.value, max?.value, "characters");
    if (length) chips.push({ label: length });
  } else {
    if (min) chips.push({ label: `${min.exclusive ? ">" : "≥"} ${formatCount(min.value)}` });
    if (max) chips.push({ label: `${max.exclusive ? "<" : "≤"} ${formatCount(max.value)}` });
  }
  if (after !== undefined) chips.push({ label: `≥ ${after}` });
  if (before !== undefined) chips.push({ label: `≤ ${before}` });
  if (multipleOf !== undefined)
    chips.push({ label: i18n.t("fields:chips.multipleOf", { value: multipleOf }) });
  if (pattern) chips.push({ label: i18n.t("fields:chips.pattern"), title: pattern });
  const count = range(items?.min, items?.max, "items");
  if (count) chips.push({ label: count });
  if (column.unique) chips.push({ label: i18n.t("fields:chips.unique") });
  return chips;
}

/**
 * What the popover sets on a column: the constraints of its type, then whether its values are
 * unique, which a list does not offer, its elements being what « Sans doublon » says of a field.
 */
export function columnConstrainable(column: TableColumn) {
  return column.primaryKey !== true && (!column.array || constraintKeysOf(column).length > 0);
}

function ColumnConstraintsForm({
  column,
  disabled,
  onConstrain,
  onUnique,
}: {
  column: TableColumn;
  disabled: boolean;
  onConstrain: ConstrainColumn;
  onUnique: (unique: boolean) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("fields");
  const keys = new Set(constraintKeysOf(column));
  const kind = constraintKindOf(column);
  // From the column as last read; the writer keeps what changed since (J24).
  const write = (change: (current: ColumnConstraints) => ColumnConstraints) => {
    const from = column.constraints ?? {};
    return onConstrain(change(from), from);
  };
  const bound =
    (side: "min" | "max", typed: (text: string) => number | undefined) => (text: string) => {
      const value = typed(text);
      return write((current) =>
        withValue(current, side, value === undefined ? undefined : { value }),
      );
    };
  const items = (side: "min" | "max") => (text: string) =>
    write((current) => withItem(current, side, countTyped(text)));
  const date = (side: "after" | "before") => (text: string) =>
    write((current) => withValue(current, side, text.trim() === "" ? undefined : text.trim()));
  const { min, max, multipleOf, pattern, after, before } = column.constraints ?? {};
  const strict = (side: "min" | "max") =>
    column.constraints?.[side]?.exclusive
      ? side === "min"
        ? "Exclu (>)"
        : "Exclu (<)"
      : undefined;
  return (
    <>
      {kind === "number" && (
        <>
          <Bounds>
            <SettingField
              label={t("constraints.min")}
              value={min && String(min.value)}
              hint={strict("min")}
              mono
              disabled={disabled}
              onCommit={bound("min", numberTyped)}
            />
            <SettingField
              label={t("constraints.max")}
              value={max && String(max.value)}
              hint={strict("max")}
              mono
              disabled={disabled}
              onCommit={bound("max", numberTyped)}
            />
          </Bounds>
          {keys.has("multipleOf") && (
            <SettingField
              label={t("constraints.multipleOf")}
              value={multipleOf === undefined ? undefined : String(multipleOf)}
              mono
              disabled={disabled}
              onCommit={(text) =>
                write((current) => withValue(current, "multipleOf", numberTyped(text)))
              }
            />
          )}
        </>
      )}
      {kind === "text" && (
        <>
          <Bounds>
            <SettingField
              label={t("constraints.minLength")}
              value={min && String(min.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={bound("min", countTyped)}
            />
            <SettingField
              label={t("constraints.maxLength")}
              value={max && String(max.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={bound("max", countTyped)}
            />
          </Bounds>
          <SettingField
            label={t("constraints.pattern")}
            value={pattern}
            placeholder="/^[A-Z]{3}$/"
            mono
            disabled={disabled}
            onCommit={(text) =>
              write((current) => withValue(current, "pattern", patternTyped(text)))
            }
          />
        </>
      )}
      {kind === "date" && (
        <>
          <SettingField
            label={t("constraints.after")}
            value={after}
            placeholder="2026-01-31"
            mono
            disabled={disabled}
            onCommit={date("after")}
          />
          <SettingField
            label={t("constraints.before")}
            value={before}
            placeholder="2026-12-31"
            mono
            disabled={disabled}
            onCommit={date("before")}
          />
          <p className="text-xs text-muted-foreground">
            {column.type === "timestamp" ? (
              <Trans
                t={t}
                i18nKey="constraints.datesIncludedZone"
                values={{ date: "2026-01-31T09:00:00Z" }}
                components={{ date: <span className="font-mono whitespace-nowrap" /> }}
              />
            ) : (
              t("constraints.datesIncluded")
            )}
          </p>
        </>
      )}
      {kind === "list" && (
        <Bounds>
          <SettingField
            label={t("constraints.minItems")}
            value={column.constraints?.items?.min?.toString()}
            mono
            inputMode="numeric"
            disabled={disabled}
            onCommit={items("min")}
          />
          <SettingField
            label={t("constraints.maxItems")}
            value={column.constraints?.items?.max?.toString()}
            mono
            inputMode="numeric"
            disabled={disabled}
            onCommit={items("max")}
          />
        </Bounds>
      )}
      {!column.array && (
        <div className="flex flex-col gap-0.5">
          <CheckboxSetting
            label={t("constraints.unique")}
            checked={column.unique === true}
            disabled={disabled}
            onChoose={onUnique}
          />
          <p className="pl-6 text-xs text-muted-foreground">{t("constraints.uniqueRows")}</p>
        </div>
      )}
    </>
  );
}

/** The button of a column's constraints, after its chips, and the popover it opens. */
export function ColumnConstraintsButton({
  column,
  disabled,
  onConstrain,
  onUnique,
}: {
  column: TableColumn;
  disabled: boolean;
  onConstrain: ConstrainColumn;
  onUnique: (unique: boolean) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("fields");
  return (
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton
            label={t("constraints.of", { name: column.name })}
            className="size-6 shrink-0"
          >
            <SlidersHorizontal className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={t("constraints.title", { name: column.name })}
        className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        <h3 className="text-sm font-semibold">
          <Trans
            t={t}
            i18nKey="constraints.titleOf"
            values={{ name: column.name }}
            components={{ name: <span className="font-mono" /> }}
          />
        </h3>
        <ColumnConstraintsForm
          column={column}
          disabled={disabled}
          onConstrain={onConstrain}
          onUnique={onUnique}
        />
        <p className="text-xs text-muted-foreground">{t("constraints.byDatabase")}</p>
      </PopoverPopup>
    </PopoverRoot>
  );
}
