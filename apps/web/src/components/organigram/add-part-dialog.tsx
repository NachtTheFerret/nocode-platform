import { Dialog } from "@base-ui/react/dialog";
import type { Imported, NewPart } from "@repo/element-index";
import { Plus } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";

import { FormError } from "#src/components/form";
import { DURATION_HINT, WRITE_FAILED } from "#src/components/organigram/part-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";

// Adding a part to a workflow (V3-ajouter-etape, in its plain form): its kind, then what the
// writer needs to write it; the drawer of the new part sets the rest.

/** An event the workflow can wait for or emit: its name, and how the file imports it. */
export interface KnownEvent extends Imported {
  name: string;
  /** The fields its schema has, when the index read them. */
  fields: readonly string[];
  /** Its file in the branch. */
  path?: string;
}

const KINDS = [
  { value: "code", label: "Étape de code" },
  { value: "http", label: "Appel HTTP" },
  { value: "sleep", label: "Dormir" },
  { value: "wait", label: "Attendre un événement" },
  { value: "emit", label: "Émettre un événement" },
  { value: "fail", label: "Échouer" },
  { value: "group", label: "Groupe" },
  { value: "if", label: "Si" },
  { value: "try", label: "Essayer" },
  { value: "for", label: "Pour chaque" },
] as const;

type Kind = (typeof KINDS)[number]["value"];

/** The fields of the dialog, each kept as typed. */
type FieldName =
  | "name"
  | "url"
  | "method"
  | "key"
  | "duration"
  | "event"
  | "timeout"
  | "status"
  | "message"
  | "condition"
  | "item"
  | "over";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** A field of the dialog: its label, its input, what it expects and what is wrong with it. */
function Labelled({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: (props: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": true | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </FieldLabel>
      {children({
        id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {hint && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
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
 * The dialog that adds a part where its opener says: after a part, first in a block, at the end.
 * It gives the writer the new part, and says there why it could not be added. Each opening starts
 * afresh.
 */
export function AddPartDialog({
  open,
  onOpenChange,
  where,
  events,
  waiting = false,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where it goes, in words: « après label », « dans En cas d'échec ». */
  where: string;
  events: KnownEvent[];
  /** Another edit is on its way: the part is added once it has landed. */
  waiting?: boolean;
  onAdd: (part: NewPart) => Promise<string | undefined>;
}) {
  const [kind, setKind] = useState<Kind>("code");
  const [values, setValues] = useState<Partial<Record<FieldName, string>>>({});
  // Why it was refused, and the field it is about when it is one of them.
  const [error, setError] = useState<{ message: string; field?: FieldName }>();
  const [busy, setBusy] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setKind("code");
      setValues({});
      setError(undefined);
    }
  }
  const value = (name: FieldName, fallback = "") => values[name] ?? fallback;
  const set =
    (name: FieldName) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setValues((current) => ({ ...current, [name]: event.target.value }));
      setError(undefined);
    };
  const eventOf = () => events.find((event) => event.name === value("event", events[0]?.name));
  const errorOf = (name: FieldName) => (error?.field === name ? error.message : undefined);

  const partOf = (): NewPart | { refused: string } => {
    switch (kind) {
      case "code":
        return { kind: "step", name: value("name"), does: "code" };
      case "http":
        return {
          kind: "step",
          name: value("name"),
          does: "http",
          method: value("method", "POST"),
          url: value("url"),
        };
      case "sleep":
        return { kind: "sleep", key: value("key"), duration: value("duration") || "1h" };
      case "wait": {
        const event = eventOf();
        if (!event) return { refused: "Aucun événement de cette application à attendre." };
        const timeout = value("timeout");
        return {
          kind: "wait",
          key: value("key"),
          event: { local: event.local, from: event.from },
          ...(timeout ? { timeout } : {}),
        };
      }
      case "emit": {
        const event = eventOf();
        if (!event) return { refused: "Aucun événement de cette application à émettre." };
        return { kind: "emit", event: { local: event.local, from: event.from } };
      }
      case "fail":
        // An emptied field is the code it shows: 500. Anything else the writer checks.
        return {
          kind: "fail",
          status: Number(value("status") || "500"),
          message: value("message"),
        };
      case "group":
        return { kind: "group", key: value("key") };
      case "if":
        return { kind: "if", condition: value("condition") || "true" };
      case "try":
        return { kind: "try" };
      case "for":
        return { kind: "for", item: value("item") || "item", over: value("over") || "[]" };
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || waiting) return;
    const part = partOf();
    if ("refused" in part) {
      setError({ message: part.refused });
      return;
    }
    if ((part.kind === "sleep" || part.kind === "wait" || part.kind === "group") && !part.key) {
      setError({ message: "Donnez-lui une clé : son nom dans le journal.", field: "key" });
      return;
    }
    setBusy(true);
    try {
      const why = await onAdd(part);
      if (why) setError({ message: why });
      else onOpenChange(false);
    } catch (failure) {
      console.error(failure);
      setError({ message: WRITE_FAILED });
    } finally {
      setBusy(false);
    }
  };

  const text = (
    name: FieldName,
    label: string,
    options: { hint?: string; mono?: boolean; placeholder?: string } = {},
  ) => (
    <Labelled label={label} hint={options.hint} error={errorOf(name)}>
      {(props) => (
        <Input
          {...props}
          value={value(name)}
          placeholder={options.placeholder}
          className={options.mono ? "font-mono" : undefined}
          onChange={set(name)}
        />
      )}
    </Labelled>
  );
  const eventChoice = (
    <Labelled label="Événement">
      {(props) => (
        <Select {...props} value={value("event", events[0]?.name)} onChange={set("event")}>
          {events.map((event) => (
            <option key={event.name} value={event.name}>
              {event.name}
            </option>
          ))}
        </Select>
      )}
    </Labelled>
  );

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),28rem)] flex-col gap-4 p-5"
    >
      <div className="flex flex-col gap-1">
        <Dialog.Title className="text-base font-semibold">Ajouter une partie</Dialog.Title>
        <Dialog.Description className="text-sm text-muted-foreground">{where}</Dialog.Description>
      </div>
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Labelled label="Sorte">
          {(props) => (
            <Select
              {...props}
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as Kind);
                setError(undefined);
              }}
            >
              {KINDS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Labelled>
        {(kind === "code" || kind === "http") &&
          text("name", "Nom de la méthode", {
            mono: true,
            hint: "Sa clé dans le journal : des lettres, des chiffres, _ et $.",
          })}
        {kind === "http" && (
          <>
            <Labelled label="Méthode HTTP">
              {(props) => (
                <Select {...props} value={value("method", "POST")} onChange={set("method")}>
                  {METHODS.map((method) => (
                    <option key={method}>{method}</option>
                  ))}
                </Select>
              )}
            </Labelled>
            {text("url", "Adresse", { mono: true, placeholder: "https://" })}
          </>
        )}
        {(kind === "sleep" || kind === "wait" || kind === "group") &&
          text("key", "Clé", {
            mono: true,
            hint:
              kind === "wait"
                ? "Son nom dans le journal, et celui de la valeur qu'elle donne."
                : "Son nom dans le journal.",
          })}
        {kind === "sleep" &&
          text("duration", "Durée", { mono: true, placeholder: "1h", hint: DURATION_HINT })}
        {(kind === "wait" || kind === "emit") && eventChoice}
        {kind === "wait" &&
          text("timeout", "Délai", {
            mono: true,
            placeholder: "aucun",
            hint: `Vide : il attend sans fin. ${DURATION_HINT}`,
          })}
        {kind === "fail" && (
          <>
            {text("status", "Code", { placeholder: "500" })}
            {text("message", "Message")}
          </>
        )}
        {kind === "if" &&
          text("condition", "Condition", { mono: true, placeholder: "input.amount > 100" })}
        {kind === "for" && (
          <>
            {text("item", "Élément", { mono: true, placeholder: "item" })}
            {text("over", "Liste", { mono: true, placeholder: "input.items" })}
          </>
        )}
        {error && error.field === undefined && <FormError message={error.message} />}
        <div className="flex justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" type="button" />} disabled={busy}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={busy || waiting}>
            <Plus aria-hidden /> Ajouter
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
