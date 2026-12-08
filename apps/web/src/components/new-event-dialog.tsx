import { Dialog } from "@base-ui/react/dialog";
import { checkNewEvent, createEvent, eventPathOf, type NewEvent } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, Zap } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { useReadElementIndex } from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { type FieldRow, FieldRows, type FieldWords } from "#src/components/field-rows";
import { FormError } from "#src/components/form";
import { saveCreation, settledFile, useNearestModule } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { fileName } from "#src/lib/files";

// « Nouvel événement » (mockup V3-nouvel-element, lot 8 of the big test): its file in the folder
// `events/` of the one chosen, its payload from the fields given, and its declaration to the
// engine in the nearest module. Saved as drafts, all or none.

const PAYLOAD: FieldWords = {
  title: "Charge utile",
  name: (place) => `Nom du champ ${place} de la charge utile`,
  type: (row) => `Type du champ ${row}`,
  remove: (row) => `Retirer le champ ${row}`,
  add: "Ajouter un champ",
};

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
  const nameId = useId();
  const [name, setName] = useState("");
  const [rows, setRows] = useState<FieldRow[]>([]);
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
    drafts,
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
          <FieldLabel htmlFor={nameId}>Nom</FieldLabel>
          <Input
            id={nameId}
            value={name}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            placeholder="order.shipped"
            aria-describedby={`${nameId}-hint`}
            onChange={(changed) => setName(changed.target.value)}
          />
          <FieldDescription
            id={`${nameId}-hint`}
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
        <FieldRows words={PAYLOAD} rows={rows} onRowsChange={setRows} />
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
