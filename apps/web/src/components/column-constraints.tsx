import { Popover } from "@base-ui/react/popover";
import {
  type ColumnConstraints,
  constraintKeysOf,
  constraintKindOf,
  type TableColumn,
} from "@repo/element-index";
import { SlidersHorizontal } from "lucide-react";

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
    const length = range(min?.value, max?.value, "car.", "car.");
    if (length) chips.push({ label: length });
  } else {
    if (min) chips.push({ label: `${min.exclusive ? ">" : "≥"} ${formatCount(min.value)}` });
    if (max) chips.push({ label: `${max.exclusive ? "<" : "≤"} ${formatCount(max.value)}` });
  }
  if (after !== undefined) chips.push({ label: `≥ ${after}` });
  if (before !== undefined) chips.push({ label: `≤ ${before}` });
  if (multipleOf !== undefined) chips.push({ label: `multiple de ${formatCount(multipleOf)}` });
  if (pattern) chips.push({ label: "motif", title: pattern });
  const count = range(items?.min, items?.max, "élément", "éléments");
  if (count) chips.push({ label: count });
  if (column.unique) chips.push({ label: "sans doublon" });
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
              label="Minimum"
              value={min && String(min.value)}
              hint={strict("min")}
              mono
              disabled={disabled}
              onCommit={bound("min", numberTyped)}
            />
            <SettingField
              label="Maximum"
              value={max && String(max.value)}
              hint={strict("max")}
              mono
              disabled={disabled}
              onCommit={bound("max", numberTyped)}
            />
          </Bounds>
          {keys.has("multipleOf") && (
            <SettingField
              label="Multiple de"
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
              label="Longueur min."
              value={min && String(min.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={bound("min", countTyped)}
            />
            <SettingField
              label="Longueur max."
              value={max && String(max.value)}
              mono
              inputMode="numeric"
              disabled={disabled}
              onCommit={bound("max", countTyped)}
            />
          </Bounds>
          <SettingField
            label="Motif"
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
            label="Après"
            value={after}
            placeholder="2026-01-31"
            mono
            disabled={disabled}
            onCommit={date("after")}
          />
          <SettingField
            label="Avant"
            value={before}
            placeholder="2026-12-31"
            mono
            disabled={disabled}
            onCommit={date("before")}
          />
          <p className="text-xs text-muted-foreground">
            Dates incluses.
            {column.type === "timestamp" && (
              <>
                {" "}
                Un moment s'écrit avec son fuseau :{" "}
                <span className="font-mono whitespace-nowrap">2026-01-31T09:00:00Z</span>.
              </>
            )}
          </p>
        </>
      )}
      {kind === "list" && (
        <Bounds>
          <SettingField
            label="Éléments min."
            value={column.constraints?.items?.min?.toString()}
            mono
            inputMode="numeric"
            disabled={disabled}
            onCommit={items("min")}
          />
          <SettingField
            label="Éléments max."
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
            label="Sans doublon"
            checked={column.unique === true}
            disabled={disabled}
            onChoose={onUnique}
          />
          <p className="pl-6 text-xs text-muted-foreground">
            Deux lignes n'ont jamais la même valeur.
          </p>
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
  return (
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton label={`Contraintes de ${column.name}`} className="size-6 shrink-0">
            <SlidersHorizontal className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={`Contraintes · ${column.name}`}
        className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        <h3 className="text-sm font-semibold">
          Contraintes · <span className="font-mono">{column.name}</span>
        </h3>
        <ColumnConstraintsForm
          column={column}
          disabled={disabled}
          onConstrain={onConstrain}
          onUnique={onUnique}
        />
        <p className="text-xs text-muted-foreground">
          La base les vérifie à chaque écriture : une étape, l'onglet Données ou l'API ne peuvent
          pas écrire une ligne qui ne les respecte pas.
        </p>
      </PopoverPopup>
    </PopoverRoot>
  );
}
