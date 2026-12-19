import { Popover } from "@base-ui/react/popover";
import {
  NEW_COLUMN_TYPES,
  type NewColumnType,
  type TableColumn,
  type TableReference,
} from "@repo/element-index";
import { Pencil } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { ChoiceValues, Target } from "#src/components/table-columns";
import { Button } from "#src/components/ui/button";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { wordsOf } from "#src/lib/type-words";

// The popover « Type · <colonne> » of a table's form (#455): the type of a column, picked as
// « Nouvelle table » picks it, with the values of a list or the table a relation points at. The
// rows already there are converted at the commit, whose window says what they lose.

/** The functions of Drizzle by what « Nouvelle table » calls them: the one list of types. */
export const TYPE_NAMES: Record<string, NewColumnType> = {
  text: "string",
  varchar: "string",
  char: "string",
  integer: "int",
  smallint: "int",
  bigint: "int",
  serial: "int",
  numeric: "decimal",
  doublePrecision: "number",
  real: "number",
  boolean: "boolean",
  uuid: "uuid",
  date: "date",
  timestamp: "datetime",
};

/** The type a column is, as the form picks one; a text for one it does not write. */
function newTypeOf(column: TableColumn): NewColumnType {
  if (column.references) return "relation";
  if (column.values && TYPE_NAMES[column.type] !== "string") return "enum";
  return TYPE_NAMES[column.type] ?? "string";
}

/** The type a column takes: the values of a list, the table of a relation with it. */
export interface ColumnTypeChoice {
  type: NewColumnType;
  values?: string[];
  references?: TableReference;
}

/** The button of a column's type, after its words, and the popover it opens. */
export function ColumnTypeButton({
  column,
  tables,
  disabled,
  onType,
}: {
  column: TableColumn;
  /** The tables a relation can point at. */
  tables: readonly TableReference[];
  disabled: boolean;
  /** Writes the type: why it could not, or nothing. */
  onType: (choice: ColumnTypeChoice) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("fields");
  const [open, setOpen] = useState(false);
  return (
    <PopoverRoot open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <IconButton
            label={t("type.of", { name: column.name })}
            className="size-6 shrink-0"
            disabled={disabled}
          >
            <Pencil className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={t("type.title", { name: column.name })}
        className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        {/* Drawn again as it opens: what was picked and not written goes. */}
        {open && (
          <TypeForm
            column={column}
            tables={tables}
            disabled={disabled}
            onType={async (choice) => {
              const refused = await onType(choice);
              if (refused === undefined) setOpen(false);
              return refused;
            }}
          />
        )}
      </PopoverPopup>
    </PopoverRoot>
  );
}

function TypeForm({
  column,
  tables,
  disabled,
  onType,
}: {
  column: TableColumn;
  tables: readonly TableReference[];
  disabled: boolean;
  onType: (choice: ColumnTypeChoice) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("fields");
  const id = useId();
  const now = newTypeOf(column);
  const [type, setType] = useState(now);
  const [values, setValues] = useState(column.values ?? []);
  const [target, setTarget] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const references = tables.find((table) => table.name === target);
  const ready =
    type !== now &&
    (type !== "enum" || values.length > 0) &&
    (type !== "relation" || references !== undefined);

  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    if (!ready) return;
    setSending(true);
    setError(undefined);
    try {
      setError(
        await onType({
          type,
          ...(type === "enum" ? { values } : {}),
          ...(type === "relation" && references ? { references } : {}),
        }),
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <form noValidate className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
      <h3 className="text-sm font-semibold">
        <Trans
          t={t}
          i18nKey="type.titleOf"
          values={{ name: column.name }}
          components={{ name: <span className="font-mono" /> }}
        />
      </h3>
      <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
        <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
          {t("type.label")}
        </label>
        <Select
          id={id}
          value={type}
          disabled={disabled}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(changed) => setType(changed.target.value as NewColumnType)}
        >
          {NEW_COLUMN_TYPES.map((each) => (
            <option key={each} value={each}>
              {wordsOf(each)}
            </option>
          ))}
        </Select>
      </div>
      {type === "enum" && (
        <div className="text-xs text-muted-foreground">
          <ChoiceValues said={column.name} values={values} onChange={setValues} />
        </div>
      )}
      {type === "relation" &&
        (tables.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("column.noTarget")}</p>
        ) : (
          <div className="text-xs text-muted-foreground">
            <Target said={column.name} value={target} tables={tables} onChange={setTarget} />
          </div>
        ))}
      <p className="text-xs text-muted-foreground">{t("type.hint")}</p>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={disabled || sending || !ready}>
          {t("type.change")}
        </Button>
      </div>
    </form>
  );
}
