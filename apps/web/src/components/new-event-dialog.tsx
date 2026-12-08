import { Dialog } from "@base-ui/react/dialog";
import {
  checkNewEvent,
  createEvent,
  eventPathOf,
  NEW_FIELD_TYPES,
  type NewEvent,
  type NewFieldType,
} from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, Plus, X, Zap } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { useReadElementIndex } from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { saveCreation, settledFile, useNearestModule } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { fileName } from "#src/lib/files";

// « Nouvel événement » (mockup V3-nouvel-element, lot 8 of the big test): its file in the folder
// `events/` of the one chosen, its payload from the fields given, and its declaration to the
// engine in the nearest module. Saved as drafts, all or none.

const TYPES = Object.keys(NEW_FIELD_TYPES) as NewFieldType[];

interface Row {
  /** Kept as rows come and go: React keys them by it. */
  id: number;
  name: string;
  type: NewFieldType;
}

export function NewEventDialog({
  projectId,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  /** The folder chosen: the one last gone to in the explorer, or that of the file open. */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const queryClient = useQueryClient();
  const ids = { name: useId(), payload: useId() };
  const [name, setName] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const nextRow = useRef(0);
  const fieldsBox = useRef<HTMLDivElement>(null);
  // Where the focus goes once the rows are drawn again: the name of a row, or the button that
  // adds one when none is left.
  const focusTo = useRef<number>(undefined);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  const index = useReadElementIndex(
    projectId,
    { branch },
    { query: { enabled: open, staleTime: 30_000 } },
  );
  const { entries, modulePath, module, placeProblem } = useNearestModule({
    projectId,
    branch,
    folder,
    open,
    nothing: "rien ne déclarerait l'événement",
  });

  const event: NewEvent = {
    folder,
    name: name.trim(),
    fields: rows.map((row) => ({ name: row.name.trim(), type: row.type })),
  };
  const file = eventPathOf(event);
  const elements = index.data?.elements ?? [];
  // An event's name is the project's: two events of a name, and a workflow waits for either.
  const takenBy = elements.find(
    (element) => element.kind === "event" && element.name === event.name,
  );
  const problem =
    checkNewEvent(event) ??
    (takenBy ? `Le nom ${event.name} est déjà celui de ${takenBy.path}.` : undefined) ??
    ((entries ?? []).some((entry) => entry.path === file) ||
    elements.some((element) => element.path === file) ||
    drafts.drafts.some((draft) => draft.path === file)
      ? `${fileName(file)} existe déjà.`
      : undefined);

  const reset = () => {
    setName("");
    setRows([]);
    setTried(false);
    setFailure(undefined);
  };

  const change = (id: number, change: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));

  useEffect(() => {
    const at = focusTo.current;
    if (at === undefined) return;
    focusTo.current = undefined;
    const inputs = fieldsBox.current?.querySelectorAll<HTMLInputElement>("input");
    const next = inputs?.[Math.min(at, inputs.length - 1)];
    if (next) next.focus();
    else fieldsBox.current?.querySelector<HTMLButtonElement>("[data-add]")?.focus();
  }, [rows]);

  // The name of the new field, to type at once.
  const addRow = () => {
    nextRow.current += 1;
    focusTo.current = rows.length;
    setRows((current) => [...current, { id: nextRow.current, name: "", type: "string" }]);
  };

  // The focus where the row was.
  const removeRow = (at: number) => {
    focusTo.current = at;
    setRows((current) => current.filter((_, index) => index !== at));
  };

  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    setTried(true);
    setFailure(undefined);
    if (placeProblem !== undefined || problem !== undefined || modulePath === undefined) return;
    setSending(true);
    try {
      // Read again as it is now, once what its pane saves is saved.
      const settled = await settledFile(projectId, branch, modulePath);
      if ("failure" in settled) {
        setFailure(settled.failure);
        return;
      }
      if (!settled.shown) {
        setFailure(`${modulePath} ne se lit plus : rien n'est créé.`);
        return;
      }
      const created = createEvent(event, { path: modulePath, text: settled.shown.text });
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: created.files,
        read: new Map([[modulePath, settled.shown]]),
        queryClient,
      });
      reset();
      onCreated(created.files[0]!.path);
    } catch (error) {
      setFailure(`Rien n'est créé : ${repositoryRefusal(error)}`);
    } finally {
      setSending(false);
    }
  };

  const shown = placeProblem ?? (tried ? problem : undefined) ?? failure;
  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),36rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <Zap aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">Nouvel événement</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            Dans{" "}
            <code className="font-mono break-all">
              {folder === "" ? "la racine du dépôt" : `${folder}/`}
            </code>
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex flex-col gap-4"
      >
        <Field>
          <FieldLabel htmlFor={ids.name}>Nom</FieldLabel>
          <Input
            id={ids.name}
            value={name}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            placeholder="order.shipped"
            aria-describedby={`${ids.name}-hint`}
            onChange={(changed) => setName(changed.target.value)}
          />
          <FieldDescription
            id={`${ids.name}-hint`}
            className="flex flex-wrap justify-between gap-x-3"
          >
            <span>Les workflows l'émettent et l'attendent par ce nom.</span>
            {takenBy ? (
              <span className="text-destructive">Déjà le nom de {fileName(takenBy.path)}</span>
            ) : (
              event.name !== "" &&
              index.data && (
                <span className="text-status-success flex items-center gap-1">
                  <Check aria-hidden className="size-3.5" /> Libre dans le projet
                </span>
              )
            )}
          </FieldDescription>
        </Field>
        <div
          ref={fieldsBox}
          role="group"
          aria-labelledby={ids.payload}
          className="flex flex-col gap-2"
        >
          <span id={ids.payload} className="text-sm font-medium">
            Charge utile
          </span>
          {rows.map((row, at) => (
            <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_9rem_auto] gap-2">
              <Input
                value={row.name}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                aria-label={`Nom du champ ${at + 1} de la charge utile`}
                placeholder="order_id"
                onChange={(changed) => change(row.id, { name: changed.target.value })}
              />
              <Select
                value={row.type}
                className="font-mono"
                aria-label={`Type du champ ${row.name.trim() || at + 1}`}
                onChange={(changed) =>
                  change(row.id, { type: changed.target.value as NewFieldType })
                }
              >
                {TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </Select>
              <IconButton
                type="button"
                label={`Retirer le champ ${row.name.trim() || at + 1}`}
                onClick={() => removeRow(at)}
              >
                <X aria-hidden />
              </IconButton>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-add
            className="self-start"
            onClick={addRow}
          >
            <Plus aria-hidden /> Ajouter un champ
          </Button>
        </div>
        {modulePath && module.data && (
          <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <FilePlus aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0">
              Crée <code className="font-mono break-all">{file.slice(folder.length + 1)}</code> et
              le déclare au moteur dans <code className="font-mono">{fileName(modulePath)}</code>.
              En brouillon, jusqu'au commit.
            </p>
          </div>
        )}
        <FormError message={shown} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={sending || placeProblem !== undefined || !module.data}>
            {sending ? "Création…" : "Créer"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
