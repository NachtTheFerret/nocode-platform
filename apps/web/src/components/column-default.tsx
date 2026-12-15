import { Popover } from "@base-ui/react/popover";
import { columnDefaultOf, type DefaultKind, type TableColumn } from "@repo/element-index";
import { Pencil } from "lucide-react";
import { useId } from "react";
import { useTranslation, Trans } from "react-i18next";

import { SettingField, usePendingChoice } from "#src/components/organigram/part-settings";
import { defaultChoicesOf } from "#src/components/table-columns";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";

// The popover « Valeur par défaut · <colonne> » of a table's form (gardening test of 2026-12-15,
// K9): what a row takes when it gives none, typed or picked as its type takes it, as « Nouvelle
// table » does. One written as code (an expression, a function of the app) has no button: the cell
// says it, the Code view changes it.

/** Writes the default of a column, none when left out: why it could not, or nothing. */
export type SetDefault = (value: string | boolean | undefined) => Promise<string | undefined>;

/** One of the defaults a column can take, or none, written when it is picked. */
function DefaultChoice({
  value,
  choices,
  disabled,
  onChoose,
}: {
  value: string;
  choices: readonly (readonly [string, string])[];
  disabled: boolean;
  onChoose: (value: string) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("fields");
  const id = useId();
  const { choice, error, choose } = usePendingChoice(value, onChoose);
  return (
    <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {t("value")}
      </label>
      <Select
        id={id}
        value={choice}
        disabled={disabled}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(changed) => choose(changed.target.value)}
      >
        <option value="">{t("default.none")}</option>
        {choices.map(([each, words]) => (
          <option key={each} value={each}>
            {words}
          </option>
        ))}
      </Select>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A default as the writer takes it: `true` and `false` for a boolean, none for an empty field. */
const given = (kind: DefaultKind, value: string) =>
  value === "" ? undefined : kind === "boolean" ? value === "true" : value;

/** The button of a column's default, after it, and the popover it opens; none when it is code. */
export function ColumnDefaultButton({
  column,
  disabled,
  onDefault,
}: {
  column: TableColumn;
  disabled: boolean;
  onDefault: SetDefault;
}) {
  const { t } = useTranslation("fields");
  const now = columnDefaultOf(column);
  if (!now) return null;
  const { kind, value } = now;
  const choices = defaultChoicesOf(kind, column.values ?? []);
  return (
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton label={t("default.of", { name: column.name })} className="size-6 shrink-0">
            <Pencil className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={t("default.title", { name: column.name })}
        className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
      >
        <h3 className="text-sm font-semibold">
          <Trans
            t={t}
            i18nKey="default.titleOf"
            values={{ name: column.name }}
            components={{ name: <span className="font-mono" /> }}
          />
        </h3>
        {choices ? (
          <DefaultChoice
            value={value ?? ""}
            choices={choices}
            disabled={disabled}
            onChoose={(next) => onDefault(given(kind, next))}
          />
        ) : (
          <SettingField
            label={t("value")}
            value={value}
            placeholder={t("default.none")}
            disabled={disabled}
            onCommit={(next) => onDefault(given(kind, next))}
          />
        )}
        <p className="text-xs text-muted-foreground">{t("default.hint")}</p>
      </PopoverPopup>
    </PopoverRoot>
  );
}
