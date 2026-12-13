import { Dialog } from "@base-ui/react/dialog";
import {
  checkNewTable,
  createTable,
  type NewTable,
  SCHEMA_PATH,
  tablePathOf,
  TABLES_FOLDER,
  tableVariableOf,
} from "@repo/element-index";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, Table } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import type { Drafts } from "#src/api/generated/api.schemas";
import { type FieldRow, FieldRows, type FieldWords } from "#src/components/field-rows";
import { FormError } from "#src/components/form";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { readShown, saveCreation, settledFile } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { fileName } from "#src/lib/files";

// « Nouvelle table » (mockup V3-nouvel-element, lot 8 of the big test): its file where the
// generator writes the tables of a project, whatever the folder chosen, its columns between its
// key and its date, and its export in the schema drizzle-kit reads. Saved as drafts, all or none.
// Its migration is written by the tool after the commit, as after any commit that changes tables.

const COLUMNS: FieldWords = {
  title: "Colonnes",
  name: (place) => `Nom de la colonne ${place}`,
  type: (row) => `Type de la colonne ${row}`,
  remove: (row) => `Retirer la colonne ${row}`,
  add: "Ajouter une colonne",
};

/** A column every new table has, shown where it goes, not typed. */
function OwnColumn({ name, type, role }: { name: string; type: string; role: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_9rem_auto] items-center gap-2 px-3 text-sm">
      <code className="font-mono">{name}</code>
      <code className="font-mono text-muted-foreground">{type}</code>
      <span className="text-xs text-muted-foreground">{role}</span>
    </div>
  );
}

export function NewTableDialog({
  projectId,
  branch,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  /** The folder chosen: a table goes in the tables of the project wherever it is asked. */
  folder?: string;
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

  const index = useIndexWithDrafts(projectId, branch, { enabled: open });
  // The key of the modules the other dialogs read: a creation reads them all again.
  const schema = useQuery({
    queryKey: ["new-workflow-module", projectId, branch, SCHEMA_PATH],
    queryFn: () => readShown(projectId, branch, SCHEMA_PATH),
    enabled: open,
  });

  const table: NewTable = {
    name: name.trim(),
    columns: rows.map((row) => ({ name: row.name.trim(), type: row.type })),
  };
  const file = tablePathOf(table.name);
  const variable = tableVariableOf(table.name);
  const nameValid = checkNewTable({ name: table.name, columns: [] }) === undefined;
  // Said as it is typed, as an event's name is: refused only at « Créer », « Commandes été » went
  // unsaid with a file named after it (first pass of the staging test of 2026-12-13).
  const badName = table.name !== "" && !nameValid;
  const elements = index.data?.elements ?? [];
  // Its name in the database, and the variable the code reads it by: either taken is refused.
  const takenBy = elements.find(
    (element) =>
      element.kind === "table" && (element.name === table.name || element.declaredAs === variable),
  );
  const problem =
    checkNewTable(table) ??
    (takenBy ? `Le nom ${table.name} est déjà celui de ${takenBy.path}.` : undefined) ??
    (elements.some((element) => element.path === file) ||
    drafts.drafts.some((draft) => draft.path === file)
      ? `${fileName(file)} existe déjà.`
      : undefined);
  const placeProblem = schema.isError
    ? `${SCHEMA_PATH} n'a pas pu se lire : ${repositoryRefusal(schema.error)}`
    : schema.data === null
      ? `Le projet n'a pas de ${SCHEMA_PATH} : drizzle-kit n'y verrait pas la table.`
      : undefined;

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
    if (placeProblem !== undefined || problem !== undefined) return;
    setSending(true);
    try {
      // Read again as it is now, once what its pane saves is saved.
      const settled = await settledFile(projectId, branch, SCHEMA_PATH);
      if ("failure" in settled) {
        setFailure(settled.failure);
        return;
      }
      if (!settled.shown) {
        setFailure(`${SCHEMA_PATH} ne se lit plus : rien n'est créé.`);
        return;
      }
      const created = createTable(table, { path: SCHEMA_PATH, text: settled.shown.text });
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: created.files,
        read: new Map([[SCHEMA_PATH, settled.shown]]),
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
      placement="top"
      className="flex w-[min(calc(100vw-2rem),36rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <Table aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">Nouvelle table</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            Dans <code className="font-mono break-all">{TABLES_FOLDER}/</code>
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
            placeholder="shipments"
            aria-describedby={`${nameId}-hint`}
            onChange={(changed) => setName(changed.target.value)}
          />
          <FieldDescription
            id={`${nameId}-hint`}
            className="flex flex-wrap justify-between gap-x-3"
          >
            <span>
              Son nom en base ; le code la lit par{" "}
              <code className="font-mono">{nameValid ? variable : "shipmentsTable"}</code>.
            </span>
            {takenBy ? (
              <span className="text-destructive">Déjà le nom de {fileName(takenBy.path)}</span>
            ) : badName ? (
              <span className="text-destructive">
                Minuscules, chiffres et _, sans chiffre au début
              </span>
            ) : (
              nameValid &&
              index.data && (
                <span className="text-status-success flex items-center gap-1">
                  <Check aria-hidden className="size-3.5" /> Libre dans le projet
                </span>
              )
            )}
          </FieldDescription>
        </Field>
        <FieldRows
          words={COLUMNS}
          rows={rows}
          onRowsChange={setRows}
          // A column just added has no name yet: said at the next « Créer », not at once.
          onAdd={() => setTried(false)}
          before={<OwnColumn name="id" type="uuid" role="clé" />}
          after={<OwnColumn name="created_at" type="datetime" role="à la création" />}
        />
        {schema.data && !badName && (
          <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <FilePlus aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0">
              Crée{" "}
              <code className="font-mono break-all">
                {file.slice(TABLES_FOLDER.length - "tables".length)}
              </code>{" "}
              et l'exporte dans <code className="font-mono">{fileName(SCHEMA_PATH)}</code>. En
              brouillon, jusqu'au commit ; l'outil écrit alors sa migration avec drizzle-kit, et la
              commite à son tour.
            </p>
          </div>
        )}
        <FormError message={shown} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={sending || placeProblem !== undefined || !schema.data}>
            {sending ? "Création…" : "Créer"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
