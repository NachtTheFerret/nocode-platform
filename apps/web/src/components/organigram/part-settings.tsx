import type { Edit, OutlineNode } from "@repo/element-index";
import { type ReactNode, useId, useState } from "react";

import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { cn } from "#src/lib/utils";

// The settings of a part in its drawer (F-tiroirs-controle): what the drawer changes, written in
// the code at once by the writer (ADR 0019, revised), the file then formatted as its project does.

/** Makes an edit; gives why it could not be made, in French, or nothing. */
export type MakeEdit = (edit: Edit) => Promise<string | undefined>;

/**
 * A setting written in a field: it is written in the code when the field is left or on Entrée,
 * and says there why it could not be. A new value from the code puts the field back (its `key`).
 */
function SettingField({
  label,
  value,
  placeholder,
  hint,
  mono = false,
  inputMode,
  disabled,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  hint?: ReactNode;
  mono?: boolean;
  inputMode?: "numeric" | "text";
  disabled: boolean;
  onCommit: (next: string) => Promise<string | undefined>;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const commit = async () => {
    if (draft.trim() === value.trim()) return;
    setBusy(true);
    const why = await onCommit(draft.trim());
    setBusy(false);
    setError(why);
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <Input
        id={id}
        value={draft}
        placeholder={placeholder}
        inputMode={inputMode}
        disabled={disabled || busy}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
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
          }
        }}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** A choice between two, written in the code when it changes. */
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
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <Segmented
        label={label}
        size="sm"
        value={value}
        options={options}
        className={cn("self-start", disabled && "pointer-events-none opacity-50")}
        onChange={(next) => {
          if (disabled || next === value) return;
          void onChange(next).then(setError);
        }}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

const DURATION_HINT = "500ms, 5s, 10m, 2h ou 7d.";

/**
 * The settings a part has, as fields of its drawer; none for a part whose settings are not
 * written here (a block, an emission, code).
 */
export function PartSettings({
  node,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const settings = <Settings node={node} disabled={disabled} onEdit={onEdit} />;
  // The name of a part with one: the method of a step, or its key (V3: « Identifiant »).
  const named = "key" in node && !(node.kind === "step" && node.calls);
  return (
    <>
      {settings}
      {named && (
        <SettingField
          key={`name:${node.key}`}
          label="Identifiant"
          value={node.key}
          mono
          hint="Son nom dans le journal ; une étape en méthode change de nom avec ses appels."
          disabled={disabled}
          onCommit={(name) => onEdit({ kind: "rename", at: node.at.from, name })}
        />
      )}
    </>
  );
}

/** The settings of a part, its name aside. */
function Settings({
  node,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const at = node.at.from;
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
            key={`attempts:${node.attempts ?? ""}`}
            label="Essais"
            value={node.attempts === undefined ? "" : String(node.attempts)}
            placeholder="1"
            inputMode="numeric"
            hint="Combien de fois l'étape est tentée avant d'échouer pour de bon."
            disabled={disabled}
            onCommit={(next) =>
              onEdit({ kind: "attempts", at, attempts: next === "" ? undefined : Number(next) })
            }
          />
          <SettingField
            key={`backoff:${node.backoff ?? ""}`}
            label="Délai entre les essais"
            value={node.backoff ?? ""}
            placeholder="1s"
            mono
            hint={`Doublé à chaque essai : ${DURATION_HINT}`}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({ kind: "backoff", at, backoff: next === "" ? undefined : next })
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
              onEdit({ kind: "on-failure", at, skipWith: next === "skip" ? "null" : undefined })
            }
          />
          {skips && (
            <SettingField
              key={`skip:${node.skipWith ?? ""}`}
              label="Valeur avec laquelle le run continue"
              value={node.skipWith ?? ""}
              mono
              hint="Du code : null, une valeur, une expression."
              disabled={disabled}
              onCommit={(next) => onEdit({ kind: "on-failure", at, skipWith: next })}
            />
          )}
        </div>
      );
    }
    case "sleep":
      return (
        <SettingField
          key={`duration:${node.duration ?? ""}`}
          label="Durée"
          value={node.duration ?? ""}
          mono
          hint={DURATION_HINT}
          disabled={disabled}
          onCommit={(next) => onEdit({ kind: "duration", at, duration: next })}
        />
      );
    case "wait":
      return (
        <SettingField
          key={`timeout:${node.timeout ?? ""}`}
          label="Délai"
          value={node.timeout ?? ""}
          placeholder="aucun"
          mono
          hint={`Passé ce délai, la valeur est vide (null). Vide : il attend sans fin. ${DURATION_HINT}`}
          disabled={disabled}
          onCommit={(next) =>
            onEdit({ kind: "timeout", at, timeout: next === "" ? undefined : next })
          }
        />
      );
    case "fail":
      return (
        <div className="flex flex-col gap-4">
          <SettingField
            key={`status:${node.status ?? ""}`}
            label="Code"
            value={node.status === undefined ? "" : String(node.status)}
            inputMode="numeric"
            hint="Un statut HTTP, de 100 à 599 : celui de la réponse d'un workflow HTTP."
            disabled={disabled}
            onCommit={(next) =>
              onEdit({
                kind: "failure",
                at,
                status: next === "" ? Number.NaN : Number(next),
                message: node.message ?? "",
              })
            }
          />
          <SettingField
            key={`message:${node.message ?? ""}`}
            label="Message"
            value={node.message ?? ""}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({
                kind: "failure",
                at,
                status: node.status ?? Number.NaN,
                message: next,
              })
            }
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
          onChange={(scope) => onEdit({ kind: "scope", at, scope })}
        />
      );
    default:
      return null;
  }
}
