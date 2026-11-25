import type { Edit, OutlineNode } from "@repo/element-index";
import { type ReactNode, useId, useState } from "react";

import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { cn } from "#src/lib/utils";

// The settings of a part in its drawer (F-tiroirs-controle): what the drawer changes, written in
// the code at once by the writer (ADR 0019, revised), the file then formatted as its project does.

/** Makes an edit; gives why it could not be made, in French, or nothing. */
export type MakeEdit = (edit: Edit) => Promise<string | undefined>;

/** The part an edit names: where it starts, and whether it is the step that undoes the one there. */
export interface PartAt {
  at: number;
  undo?: true;
}

/** The durations the engine reads, said under each field that takes one. */
export const DURATION_HINT = "500ms, 5s, 10m, 2h ou 7d.";

/**
 * Said of a setting written in another form than the one the drawer reads: the code is shown, not
 * put in the field, where an edit of it would be written as a value (a template as a text).
 */
const writtenInCode = (asCode: string) => (
  <>
    Écrit en code : <code className="font-mono break-all">{asCode}</code>. Une valeur ici le
    remplace.
  </>
);

/** Said when an edit failed without a word from the writer: an error of the console. */
export const WRITE_FAILED = "Cette modification n'a pas pu s'écrire : faites-la dans la vue Code.";

/**
 * A setting written in a field: it is written in the code when the field is left or on Entrée,
 * and says there why it could not be; Échap puts back what the code says. A new value from the
 * code puts the field back, in the same input, which keeps the focus.
 */
function SettingField({
  label,
  value,
  asCode,
  placeholder,
  hint,
  mono = false,
  inputMode,
  disabled,
  onCommit,
}: {
  label: string;
  /** What the code says, as the drawer reads it; undefined when it is not said that way. */
  value: string | undefined;
  /**
   * The setting as written, when it is written in another form (a constant, a template): said
   * under the field, which starts empty.
   */
  asCode?: string | undefined;
  /** What applies when the code says nothing. */
  placeholder?: string;
  hint?: ReactNode;
  mono?: boolean;
  inputMode?: "numeric" | "text";
  disabled: boolean;
  onCommit: (next: string) => Promise<string | undefined>;
}) {
  const id = useId();
  const written = value === undefined ? asCode : undefined;
  // A setting written as code starts empty: what is typed is a value of its own.
  const current = value ?? "";
  const [draft, setDraft] = useState(current);
  const [shown, setShown] = useState(current);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // What was written last, until the code is read again with it: not written twice.
  const [sent, setSent] = useState<string>();
  if (current !== shown) {
    setShown(current);
    setDraft(current);
    setError(undefined);
    setSent(undefined);
  }
  const commit = async () => {
    const next = draft.trim();
    if (disabled || busy || next === current.trim() || next === sent) return;
    setBusy(true);
    try {
      const why = await onCommit(next);
      setError(why);
      if (why === undefined) setSent(next);
    } catch (failure) {
      console.error(failure);
      setError(WRITE_FAILED);
    } finally {
      setBusy(false);
    }
  };
  const hasHint = written !== undefined || hint !== undefined;
  const describedBy = [hasHint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </FieldLabel>
      <Input
        id={id}
        value={draft}
        placeholder={value === undefined && asCode === undefined ? placeholder : undefined}
        inputMode={inputMode}
        disabled={disabled}
        // While it is written: read only, not disabled, so that it keeps the focus.
        readOnly={busy}
        aria-busy={busy || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cn(mono && "font-mono")}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(undefined);
        }}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape" && draft !== current) {
            // The first Échap puts the field back; the next closes the drawer.
            event.preventDefault();
            event.stopPropagation();
            setDraft(current);
            setError(undefined);
          }
        }}
      />
      {hasHint && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {written !== undefined && writtenInCode(written)}
          {written !== undefined && hint !== undefined && " "}
          {hint}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </Field>
  );
}

/**
 * A choice between two, written in the code when it changes: the choice shows at once, and takes
 * no other until it is written.
 */
function SettingChoice<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  disabled: boolean;
  onChange: (next: Value) => Promise<string | undefined>;
}) {
  const id = useId();
  const [pending, setPending] = useState<Value>();
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState(value);
  // The code reads the choice again: it shows what the code says from then on. Not when the edit
  // lands, a reading before the code has it, or the choice would flip back for a moment.
  if (value !== shown) {
    setShown(value);
    setError(undefined);
    setPending(undefined);
  }
  const failed = (why: string) => {
    setError(why);
    setPending(undefined);
  };
  return (
    // Not a Field: it stretches what it holds, and the choice keeps the width of its options.
    <div data-invalid={error ? true : undefined} className="flex flex-col gap-1">
      <span aria-hidden className="text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <Segmented
        label={label}
        size="sm"
        value={pending ?? value}
        options={options}
        disabled={disabled}
        aria-describedby={error ? `${id}-error` : undefined}
        className="self-start"
        onChange={(next) => {
          if (pending !== undefined || next === value) return;
          setPending(next);
          setError(undefined);
          void onChange(next).then(
            (why) => {
              if (why !== undefined) failed(why);
            },
            (failure: unknown) => {
              console.error(failure);
              failed(WRITE_FAILED);
            },
          );
        }}
      />
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A number as typed: digits only, or NaN, which the writer refuses with its reason. */
const integer = (text: string) => (/^\d+$/.test(text) ? Number(text) : Number.NaN);

/**
 * The settings a part has, as fields of its drawer; none for a part whose settings are not
 * written here (a block, an emission, code).
 */
export function PartSettings({
  node,
  part,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  /** How its edits name it. */
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  // The name of a part with one: the method of a step, or its key (V3: « Identifiant »).
  const named = "key" in node && !(node.kind === "step" && node.calls);
  return (
    <>
      <Settings node={node} part={part} disabled={disabled} onEdit={onEdit} />
      {named && (
        <SettingField
          label="Identifiant"
          value={node.key}
          mono
          hint="Son nom dans le journal ; une étape en méthode change de nom avec ses appels."
          disabled={disabled}
          onCommit={(name) => onEdit({ kind: "rename", ...part, name })}
        />
      )}
    </>
  );
}

/** The settings of a part, its name aside. */
function Settings({
  node,
  part,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  switch (node.kind) {
    case "step": {
      if (node.calls) {
        return (
          <p className="text-sm text-muted-foreground">
            Les réglages de cette étape sont ceux de sa fonction, dans son fichier.
          </p>
        );
      }
      const skips = node.skipWith !== undefined;
      return (
        <div className="flex flex-col gap-4">
          <SettingField
            label="Essais"
            value={node.attempts === undefined ? undefined : String(node.attempts)}
            asCode={node.asCode?.attempts}
            placeholder="1"
            inputMode="numeric"
            hint="Combien de fois l'étape est tentée avant d'échouer pour de bon."
            disabled={disabled}
            onCommit={(next) =>
              onEdit({
                kind: "attempts",
                ...part,
                attempts: next === "" ? undefined : integer(next),
              })
            }
          />
          <SettingField
            label="Délai entre les essais"
            value={node.backoff}
            asCode={node.asCode?.backoff}
            placeholder="1s"
            mono
            hint={`Doublé à chaque essai : ${DURATION_HINT}`}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({ kind: "backoff", ...part, backoff: next === "" ? undefined : next })
            }
          />
          <SettingChoice
            label="Si l'étape échoue encore"
            value={skips ? "skip" : "stop"}
            options={[
              { value: "stop", label: "Arrêter le run" },
              { value: "skip", label: "Continuer avec une valeur" },
            ]}
            disabled={disabled}
            onChange={(next) =>
              onEdit({
                kind: "on-failure",
                ...part,
                skipWith: next === "skip" ? "null" : undefined,
              })
            }
          />
          {skips && (
            <SettingField
              label="Valeur avec laquelle le run continue"
              value={node.skipWith}
              mono
              hint="Du code : null, une valeur, une expression."
              disabled={disabled}
              onCommit={(next) => onEdit({ kind: "on-failure", ...part, skipWith: next })}
            />
          )}
        </div>
      );
    }
    case "sleep":
      return (
        <SettingField
          label="Durée"
          value={node.duration}
          asCode={node.asCode?.duration}
          mono
          hint={DURATION_HINT}
          disabled={disabled}
          onCommit={(next) => onEdit({ kind: "duration", ...part, duration: next })}
        />
      );
    case "wait": {
      const absent = node.timeout === undefined && node.asCode?.timeout === undefined;
      return (
        <SettingField
          label="Délai"
          value={node.timeout}
          asCode={node.asCode?.timeout}
          placeholder="aucun"
          mono
          hint={`Passé ce délai, la valeur est vide (null).${absent ? " Vide : il attend sans fin." : ""} ${DURATION_HINT}`}
          disabled={disabled}
          onCommit={(next) =>
            onEdit({ kind: "timeout", ...part, timeout: next === "" ? undefined : next })
          }
        />
      );
    }
    case "fail":
      return (
        <div className="flex flex-col gap-4">
          <SettingField
            label="Code"
            value={node.status === undefined ? undefined : String(node.status)}
            asCode={node.asCode?.status}
            inputMode="numeric"
            hint="Un statut HTTP, de 100 à 599 : celui de la réponse d'un workflow HTTP."
            disabled={disabled}
            // Only the status: the message stays as the code writes it.
            onCommit={(next) => onEdit({ kind: "failure", ...part, status: integer(next) })}
          />
          <SettingField
            label="Message"
            value={node.message}
            asCode={node.asCode?.message}
            disabled={disabled}
            onCommit={(next) => onEdit({ kind: "failure", ...part, message: next })}
          />
        </div>
      );
    case "rollback":
      return (
        <SettingChoice
          label="Portée"
          value={node.scope}
          options={[
            { value: "block", label: "Ce bloc" },
            { value: "run", label: "Tout le run" },
          ]}
          disabled={disabled}
          onChange={(scope) => onEdit({ kind: "scope", ...part, scope })}
        />
      );
    default:
      return null;
  }
}
