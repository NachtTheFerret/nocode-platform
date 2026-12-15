import type { Edit } from "@repo/element-index";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { ExpressionField } from "#src/components/organigram/expression-field";
import { type MakeEdit, useCommit } from "#src/components/organigram/part-settings";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";

// The code of a block of code in its drawer (lot 8 of the big test): in the colours of the
// editor, and written in its place when it changes, its lines at the indentation of the block
// (`blockCode` and the `code` edit of the writer). A block of code holds lines: Entrée starts one,
// and Ctrl Entrée writes, as leaving the field does. Échap puts the code back, then closes the
// drawer. Read only, it stays a field, read in full and reached with the keyboard, as values are.

/** The code of a block, which the drawer writes. */
export function CodeBlockField({
  current,
  editOf,
  disabled,
  onEdit,
}: {
  /** Its code, as its drawer shows it: `blockCode`. */
  current: string;
  /** The edit that writes the code typed. */
  editOf: (code: string) => Edit;
  /** A protected branch, a generated file, a merge on its way: nothing is written. */
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [draft, setDraft] = useState(current);
  const { error, setError, commit, putBack, fieldProps } = useCommit<string>({
    current,
    disabled,
    onCommit: (code) => onEdit(editOf(code)),
    onSync: () => setDraft(current),
  });
  const field = fieldProps(id, !disabled);
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {t("kinds.block")}
      </FieldLabel>
      <ExpressionField
        {...field}
        id={id}
        label={t("kinds.block")}
        value={draft}
        statements
        complete={undefined}
        readOnly={disabled || field.readOnly}
        onValue={(next) => {
          setDraft(next);
          setError(undefined);
        }}
        // The key of a write is the code itself, as `current` is.
        onBlur={() => commit(draft, draft)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            commit(draft, draft);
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
          {t("codeHint")}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </Field>
  );
}
