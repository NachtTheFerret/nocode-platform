import { Dialog } from "@base-ui/react/dialog";
import type { Imported, NewPart, PartPlace } from "@repo/element-index";
import { Plus } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";

// Adding a part to a workflow (V3-ajouter-etape, in its plain form): its kind, then what the
// writer needs to write it; the drawer of the new part sets the rest.

/** An event the workflow can wait for or emit: its name, and how the file imports it. */
export interface KnownEvent extends Imported {
  name: string;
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

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** A field of the dialog: its label, its input. */
function Labelled({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * The dialog that adds a part where `place` says: after a part, or first in a block. It gives the
 * writer the new part, and says there why it could not be added.
 */
export function AddPartDialog({
  open,
  onOpenChange,
  where,
  place,
  events,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where it goes, in words: « après label », « dans En cas d'échec ». */
  where: string;
  place: PartPlace;
  events: KnownEvent[];
  onAdd: (place: PartPlace, part: NewPart) => Promise<string | undefined>;
}) {
  const [kind, setKind] = useState<Kind>("code");
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const value = (name: string, fallback = "") => values[name] ?? fallback;
  const set =
    (name: string) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setValues((current) => ({ ...current, [name]: event.target.value }));
      setError(undefined);
    };
  const eventOf = () => events.find((event) => event.name === value("event", events[0]?.name));

  const partOf = (): NewPart | string => {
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
        return { kind: "sleep", key: value("key"), duration: value("duration", "1h") };
      case "wait": {
        const event = eventOf();
        if (!event) return "Aucun événement de cette application à attendre.";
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
        if (!event) return "Aucun événement de cette application à émettre.";
        return { kind: "emit", event: { local: event.local, from: event.from } };
      }
      case "fail":
        return {
          kind: "fail",
          status: Number(value("status", "500")),
          message: value("message"),
        };
      case "group":
        return { kind: "group", key: value("key") };
      case "if":
        return { kind: "if", condition: value("condition") || "true" };
      case "try":
        return { kind: "try" };
      case "for":
        return { kind: "for", item: value("item", "item"), over: value("over") || "[]" };
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const part = partOf();
    if (typeof part === "string") {
      setError(part);
      return;
    }
    if ((part.kind === "sleep" || part.kind === "wait" || part.kind === "group") && !part.key) {
      setError("Donnez-lui une clé : son nom dans le journal.");
      return;
    }
    setBusy(true);
    const why = await onAdd(place, part);
    setBusy(false);
    if (why) setError(why);
    else {
      setValues({});
      onOpenChange(false);
    }
  };

  const text = (
    name: string,
    label: string,
    options: { hint?: string; mono?: boolean; placeholder?: string } = {},
  ) => (
    <Labelled label={label} hint={options.hint}>
      {(id) => (
        <Input
          id={id}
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
      {(id) => (
        <Select id={id} value={value("event", events[0]?.name)} onChange={set("event")}>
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
          {(id) => (
            <Select
              id={id}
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
              {(id) => (
                <Select id={id} value={value("method", "POST")} onChange={set("method")}>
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
          text("duration", "Durée", {
            mono: true,
            placeholder: "1h",
            hint: "500ms, 5s, 10m, 2h ou 7d.",
          })}
        {(kind === "wait" || kind === "emit") && eventChoice}
        {kind === "wait" &&
          text("timeout", "Délai", {
            mono: true,
            placeholder: "aucun",
            hint: "Vide : il attend sans fin.",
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
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" type="button" />} disabled={busy}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={busy}>
            <Plus aria-hidden /> Ajouter
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
