import { Dialog } from "@base-ui/react/dialog";
import {
  checkNewTable,
  createTable,
  type NewTable,
  SCHEMA_PATH,
  tablePathOf,
  tableReferenceOf,
  TABLES_FOLDER,
  tableVariableOf,
} from "@repo/element-index";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, Table } from "lucide-react";
import { type FormEvent, useId, useMemo, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { readShown, saveCreation, settledFile } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import {
  COLUMN_GRID,
  type ColumnRow,
  ColumnRows,
  columnOfRow,
} from "#src/components/table-columns";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { fileName } from "#src/lib/files";
import { wordsOf } from "#src/lib/type-words";
import { cn } from "#src/lib/utils";

// « Nouvelle table » (mockup V3-nouvel-element, lot 8 of the big test): its file where the
// generator writes the tables of a project, whatever the folder chosen, its columns between its
// key and its date, and its export in the schema drizzle-kit reads. Saved as drafts, all or none.
// Its migration is written by the tool after the commit, as after any commit that changes tables.

/** A column every new table has, shown where it goes, not typed. */
function OwnColumn({ name, type, role }: { name: string; type: string; role: string }) {
  return (
    <div className={cn(COLUMN_GRID, "px-3 text-sm")}>
      <code className="font-mono">{name}</code>
      <span className="text-muted-foreground">{type}</span>
      <span className="col-span-2 text-xs text-muted-foreground">{role}</span>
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
  const { t } = useTranslation(["creating", "common"]);
  const queryClient = useQueryClient();
  const nameId = useId();
  const [name, setName] = useState("");
  const [rows, setRows] = useState<ColumnRow[]>([]);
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

  const elements = useMemo(() => index.data?.elements ?? [], [index.data]);
  // What a relation can point at: the tables of the project with a key id, drafts too.
  const tables = useMemo(
    () =>
      elements
        .flatMap((element) => (element.kind === "table" ? [tableReferenceOf(element)] : []))
        .filter((reference) => reference !== undefined)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [elements],
  );
  const table: NewTable = {
    name: name.trim(),
    columns: rows.map((row) => columnOfRow(row, tables)),
  };
  const file = tablePathOf(table.name);
  const variable = tableVariableOf(table.name);
  const nameValid = checkNewTable({ name: table.name, columns: [] }) === undefined;
  // Said as it is typed, as an event's name is: refused only at « Créer », « Commandes été » went
  // unsaid with a file named after it (first pass of the staging test of 2026-12-13).
  const badName = table.name !== "" && !nameValid;
  // Its name in the database, and the variable the code reads it by: either taken is refused.
  const takenBy = elements.find(
    (element) =>
      element.kind === "table" && (element.name === table.name || element.declaredAs === variable),
  );
  const problem =
    checkNewTable(table) ??
    (takenBy ? t("nameTaken", { name: table.name, path: takenBy.path }) : undefined) ??
    (elements.some((element) => element.path === file) ||
    drafts.drafts.some((draft) => draft.path === file)
      ? t("fileExists", { file: fileName(file) })
      : undefined);
  const placeProblem = schema.isError
    ? t("place.notRead", { path: SCHEMA_PATH, reason: repositoryRefusal(schema.error) })
    : schema.data === null
      ? t("table.noSchema", { path: SCHEMA_PATH })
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
        setFailure(t("gone", { path: SCHEMA_PATH }));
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
      setFailure(t("failed", { reason: repositoryRefusal(error) }));
    } finally {
      setSending(false);
    }
  };

  const shown = placeProblem ?? (tried ? problem : undefined) ?? failure;
  return (
    <DialogShell
      open={open}
      onOpenChange={(next, details) => {
        if (sending) return;
        // What is typed stays until « Annuler »: closed by Échap or a click beside it, the dialog
        // opens again as it was left (gardening test of 2026-12-14, J5).
        if (!next && details.reason === "close-press") reset();
        onOpenChange(next);
      }}
      placement="top"
      // As high as the screen leaves it under its place: its columns scroll, its buttons stay.
      className="flex max-h-[calc(88svh-1rem)] w-[min(calc(100vw-2rem),36rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <Table aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">{t("table.title")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="in"
              values={{ path: `${TABLES_FOLDER}/` }}
              components={{ path: <code className="font-mono break-all" /> }}
            />
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex min-h-0 flex-col gap-4"
      >
        {/* Its focus rings drawn whole: the scroll would cut them at its edges. */}
        <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto p-1">
          <Field>
            <FieldLabel htmlFor={nameId}>{t("name")}</FieldLabel>
            <Input
              id={nameId}
              value={name}
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              placeholder={t("table.nameExample")}
              aria-describedby={`${nameId}-hint`}
              onChange={(changed) => setName(changed.target.value)}
            />
            <FieldDescription
              id={`${nameId}-hint`}
              className="flex flex-wrap justify-between gap-x-3"
            >
              <span>
                <Trans
                  t={t}
                  i18nKey="table.nameHint"
                  values={{ variable: nameValid ? variable : t("table.variableExample") }}
                  components={{ variable: <code className="font-mono" /> }}
                />
              </span>
              {takenBy ? (
                <span className="text-destructive">
                  {t("nameOf", { file: fileName(takenBy.path) })}
                </span>
              ) : badName ? (
                <span className="text-destructive">{t("table.badName")}</span>
              ) : (
                nameValid &&
                index.data && (
                  <span className="text-status-success flex items-center gap-1">
                    <Check aria-hidden className="size-3.5" /> {t("free")}
                  </span>
                )
              )}
            </FieldDescription>
          </Field>
          <ColumnRows
            rows={rows}
            tables={tables}
            onRowsChange={setRows}
            // A column just added has no name yet: said at the next « Créer », not at once.
            onAdd={() => setTried(false)}
            before={<OwnColumn name="id" type={wordsOf("uuid")} role={t("table.key")} />}
            after={
              <OwnColumn
                name="created_at"
                type={wordsOf("datetime")}
                role={t("table.onCreation")}
              />
            }
          />
          {/* Its file once it has a name: « tables/.table.ts » said nothing (J6). */}
          {schema.data && nameValid && (
            <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
              <FilePlus aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0">
                <Trans
                  t={t}
                  i18nKey="table.creates"
                  values={{
                    file: file.slice(TABLES_FOLDER.length - "tables".length),
                    schema: fileName(SCHEMA_PATH),
                  }}
                  components={{
                    file: <code className="font-mono break-all" />,
                    schema: <code className="font-mono" />,
                  }}
                />
              </p>
            </div>
          )}
        </div>
        <FormError message={shown} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || placeProblem !== undefined || !schema.data}>
            {sending ? t("common:creating") : t("create")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
