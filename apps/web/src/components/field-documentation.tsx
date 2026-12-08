import { Popover } from "@base-ui/react/popover";
import type { SchemaField } from "@repo/element-index";
import { FileText } from "lucide-react";
import { useId, useState } from "react";

import { useCommit } from "#src/components/organigram/part-settings";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { cn } from "#src/lib/utils";

// The documentation of a field (G3): the text of its `.describe("…")`, which zod gives to the JSON
// Schema of its schema, for whoever sends what it takes. The last button of its row opens it,
// « Documentation · <champ> »; where the file is written, what is typed there is written in the
// field's zod by element-index's writer, and an empty text takes it off.

/** Writes the documentation of a field: why it could not, or nothing. */
export type Describe = (description: string) => Promise<string | undefined>;

/** A text as the writer writes it: its lines ended by `\n`, no blank around it. */
const plain = (text: string) => text.replace(/\r\n?/g, "\n").trim();

/** Whether a field has documentation, as a text or in code. */
export const documented = (field: SchemaField) =>
  field.description !== undefined || field.descriptionCode !== undefined;

/** Its first line, cut: what the tooltip of its button says of it. */
function summary(text: string) {
  const line = plain(text).split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * The button of a field's documentation, at the end of its row (24×24, FileText), and the popover
 * « Documentation · <champ> » it opens. A field with documentation has it in the foreground, its
 * first line in its tooltip. With `onDescribe`, the popover writes it; read only without.
 */
export function DocumentationButton({
  field,
  disabled,
  onDescribe,
}: {
  field: SchemaField;
  disabled: boolean;
  onDescribe?: Describe | undefined;
}) {
  const name = `${field.parent === undefined ? "" : `${field.parent}.`}${field.name}`;
  const label = `Documentation de ${name}`;
  const text = field.description === undefined ? "" : plain(field.description);
  return (
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton
            label={label}
            title={text === "" ? label : `${label} : ${summary(text)}`}
            className={cn(
              "size-6 shrink-0",
              documented(field) ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <FileText className="size-3.5" />
          </IconButton>
        }
      />
      <PopoverPopup
        label={`Documentation · ${name}`}
        align="end"
        className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-2 p-3"
      >
        <h3 className="text-sm font-semibold">
          Documentation · <span className="font-mono">{name}</span>
        </h3>
        {field.descriptionCode !== undefined ? (
          // A constant, a template with values: the code gives it, the popover does not write it.
          <>
            <code className="rounded-md border bg-muted/50 px-2 py-1 font-mono text-xs break-all">
              {field.descriptionCode}
            </code>
            <p className="text-xs text-muted-foreground">
              Écrite en code : elle se change dans la vue Code.
            </p>
          </>
        ) : onDescribe ? (
          <DocumentationField
            field={field}
            label={label}
            disabled={disabled}
            onDescribe={onDescribe}
          />
        ) : text === "" ? (
          <p className="text-sm text-muted-foreground">Pas encore de documentation.</p>
        ) : (
          <p className="text-sm break-words whitespace-pre-wrap">{text}</p>
        )}
      </PopoverPopup>
    </PopoverRoot>
  );
}

/**
 * The text of a field's documentation, written when left or on Entrée (Maj+Entrée goes to the
 * line); Échap puts it back, the next one closes the popover. Emptied, it is taken off.
 */
function DocumentationField({
  field,
  label,
  disabled,
  onDescribe,
}: {
  field: SchemaField;
  label: string;
  disabled: boolean;
  onDescribe: Describe;
}) {
  const id = useId();
  const current = field.description ?? "";
  const [draft, setDraft] = useState(current);
  const { busy, error, setError, commit, putBack, fieldProps } = useCommit<string>({
    current: plain(current),
    disabled,
    onCommit: onDescribe,
    onSync: () => setDraft(current),
  });
  const write = () => commit(plain(draft), plain(draft));
  return (
    <div className="flex flex-col gap-1">
      <textarea
        id={id}
        aria-label={label}
        value={draft}
        rows={4}
        spellCheck
        placeholder={disabled ? undefined : "Ce que ce champ contient, pour qui l'envoie"}
        {...fieldProps(id, !disabled)}
        // Read only in a file that is: its text still reads and copies.
        readOnly={disabled || busy}
        className="min-h-20 w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/14"
        onChange={(event) => {
          setDraft(event.target.value);
          setError(undefined);
        }}
        onBlur={write}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            write();
          } else if (event.key === "Escape" && draft !== current) {
            // The first Échap puts the text back; the next closes the popover.
            event.preventDefault();
            event.stopPropagation();
            putBack();
          }
        }}
      />
      {!disabled && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          Entrée l'écrit, Maj+Entrée va à la ligne. Vide, elle est retirée.
        </p>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}
