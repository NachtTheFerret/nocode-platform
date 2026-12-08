import { Dialog } from "@base-ui/react/dialog";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { createApplicationSchema, MAX_APPLICATIONS, slugOf } from "@repo/schemas";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AppWindow, Check, FolderPlus, Server, Undo2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import {
  createApplication,
  getListDraftsQueryKey,
  getReadRepositoryFileQueryOptions,
  getReadRepositoryTreeQueryOptions,
  useGetRepository,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { errorMessage, FormError } from "#src/components/form";
import type { WriteProject } from "#src/components/project-writes";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { projectEditorLink } from "#src/lib/links";

// « Nouvelle application » (mockup F-application-nouvelle, lot 3 of the big test): the folder
// apps/<dossier> made from the model of an API, as drafts of a branch; the application is « À
// venir » until the default branch has its folder.

/** The port where the first application of a project listens on a developer's machine. */
const FIRST_PORT = 3000;

/** The port an `.env.example` gives its application: its line PORT=. */
const portOf = (text: string) => {
  const found = /^PORT=(\d+)\s*$/m.exec(text);
  return found ? Number(found[1]) : undefined;
};

/** « 3000 », « 3000 et 3001 », « 3000, 3001 et 3002 ». */
const listOf = (items: string[]) =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} et ${items.at(-1)}`;

const notFound = (error: unknown) => (error as { status?: number } | null)?.status === 404;

type FieldName = "name" | "slug" | "port";

/** Why the server refused, said on the field it is about when it is about one. */
function refusalOf(error: unknown, folder: string, branch: string) {
  const failed = error as Error & { status?: number; info?: { problem?: string } };
  const message = errorMessage(failed);
  if (failed.status === 409 && failed.info?.problem === undefined) {
    if (/application named/.test(message)) {
      return { field: "name" as const, text: "Ce projet a déjà une application de ce nom." };
    }
    if (/identifier is/.test(message)) {
      return { field: "slug" as const, text: "Une application du projet a déjà ce dossier." };
    }
    if (/applications already/.test(message)) {
      return {
        text: `Le projet a déjà ${MAX_APPLICATIONS} applications, le plus que l'outil tient : supprimez-en une qui n'a plus de dossier.`,
      };
    }
  }
  if (failed.info?.problem === "file_exists") {
    return {
      field: "slug" as const,
      text: `apps/${folder} est déjà sur la branche ${branch}, ou y a des brouillons.`,
    };
  }
  return { text: `Rien n'est créé : ${repositoryRefusal(error)}` };
}

export function NewApplicationDialog({
  project,
  open,
  onOpenChange,
  write,
}: {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  write: WriteProject;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [typedFolder, setTypedFolder] = useState<string>();
  const [typedPort, setTypedPort] = useState<string>();
  const [chosenBranch, setChosenBranch] = useState<string>();
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ field?: FieldName; text: string }>();
  const [sending, setSending] = useState(false);

  const repository = useGetRepository(project.id, { query: { enabled: open } });
  const workspace = repository.data?.workspace ?? null;
  // A protected environment's branch is read only: no draft goes there.
  const locked = new Set(
    project.environments.flatMap((environment) =>
      environment.protected && environment.branch !== null ? [environment.branch] : [],
    ),
  );
  const branches = workspace?.branches.map((branch) => branch.name) ?? [];
  const branch =
    chosenBranch ??
    (workspace && !locked.has(workspace.defaultBranch)
      ? workspace.defaultBranch
      : branches.find((candidate) => !locked.has(candidate)));

  const derived = name.trim() === "" ? "" : slugOf(name, "app");
  const folder = typedFolder ?? derived;

  // What apps/ holds on the branch: its folders, and the port each one's .env.example gives.
  const tree = useQuery({
    ...getReadRepositoryTreeQueryOptions(project.id, { branch: branch ?? "", path: "apps" }),
    enabled: open && branch !== undefined,
    retry: false,
  });
  const folders =
    tree.data?.entries.filter((entry) => entry.type === "folder") ??
    (notFound(tree.error) ? [] : undefined);
  const examples = useQueries({
    queries: (folders ?? []).map((entry) => ({
      ...getReadRepositoryFileQueryOptions(project.id, {
        branch: branch ?? "",
        path: `${entry.path}/.env.example`,
      }),
      retry: false,
    })),
  });
  const taken = new Map<number, string>();
  folders?.forEach((entry, index) => {
    const content = examples[index]?.data?.content;
    const port = typeof content === "string" ? portOf(content) : undefined;
    if (port !== undefined && !taken.has(port)) {
      taken.set(
        port,
        project.applications.find((app) => app.slug === entry.name)?.name ?? entry.name,
      );
    }
  });
  const portsRead = folders !== undefined && examples.every((example) => !example.isPending);
  let nextPort = FIRST_PORT;
  while (taken.has(nextPort)) nextPort += 1;
  const port = typedPort ?? (portsRead ? String(nextPort) : "");
  const takenPorts = [...taken.keys()].toSorted((a, b) => a - b);

  const parsed = createApplicationSchema.safeParse({
    name,
    slug: folder,
    type: "api",
    port: port === "" ? Number.NaN : Number(port),
    branch: branch ?? "",
  });
  const issues = new Map<string, string>();
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0]);
      if (!issues.has(field)) issues.set(field, issue.message);
    }
  }
  const ownedBy = project.applications.find((application) => application.slug === folder);
  const onBranch = folders?.some((entry) => entry.name === folder) ?? false;
  const folderTaken = ownedBy
    ? `Déjà le dossier de l'application ${ownedBy.name}.`
    : onBranch
      ? `apps/${folder} est déjà sur la branche ${branch}.`
      : undefined;
  const errorOf = (field: FieldName) =>
    (refused?.field === field ? refused.text : undefined) ??
    (tried ? issues.get(field) : undefined);
  const full = project.applications.length >= MAX_APPLICATIONS;
  const noBranch = repository.data !== undefined && branch === undefined;

  const reset = () => {
    setName("");
    setTypedFolder(undefined);
    setTypedPort(undefined);
    setChosenBranch(undefined);
    setTried(false);
    setRefused(undefined);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    setRefused(undefined);
    if (!parsed.success || folderTaken !== undefined || full || branch === undefined) {
      return;
    }
    setSending(true);
    try {
      const created = await createApplication(project.id, parsed.data);
      write(project.id, (current) => ({
        ...current,
        applications: [...current.applications, created.application],
      }));
      void queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(project.id, { branch }),
      });
      reset();
      onOpenChange(false);
      // Its files are in the changes of the branch: the editor shows them.
      await navigate(projectEditorLink(project.slug, { branch }));
    } catch (error) {
      setRefused(refusalOf(error, folder, branch));
    } finally {
      setSending(false);
    }
  };

  const nameError = errorOf("name");
  // Taken is said as it is typed; what is not a folder name, once « Créer » is pressed.
  const folderState = errorOf("slug") ?? folderTaken;
  const free = folder !== "" && folders !== undefined && !issues.has("slug");
  const portError = errorOf("port");
  const general = refused?.field === undefined ? refused?.text : undefined;
  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),32rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <FolderPlus aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">Nouvelle application</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            Un dossier de plus dans <code className="font-mono">apps/</code>, en brouillon.
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex flex-col gap-4"
      >
        <Field data-invalid={nameError !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-name`}>Nom</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            placeholder="Facturation"
            aria-invalid={nameError !== undefined}
            aria-describedby={nameError === undefined ? undefined : `${id}-name-error`}
            onChange={(changed) => {
              setName(changed.target.value);
              if (refused?.field === "name") setRefused(undefined);
            }}
          />
          {nameError !== undefined && <FieldError id={`${id}-name-error`}>{nameError}</FieldError>}
        </Field>
        <Field data-invalid={folderState !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-folder`}>
            Dossier <span className="font-normal text-muted-foreground">dans apps/</span>
          </FieldLabel>
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive">
              <span aria-hidden className="pl-2.5 font-mono text-sm text-muted-foreground">
                apps/
              </span>
              <Input
                id={`${id}-folder`}
                value={folder}
                autoComplete="off"
                spellCheck={false}
                className="border-0 pl-0.5 font-mono focus-visible:ring-0"
                aria-invalid={folderState !== undefined}
                aria-describedby={`${id}-folder-state`}
                onChange={(changed) => {
                  setTypedFolder(changed.target.value);
                  if (refused?.field === "slug") setRefused(undefined);
                }}
              />
            </div>
            {typedFolder !== undefined && typedFolder !== derived && derived !== "" && (
              <IconButton
                label={`Revenir au dossier tiré du nom : apps/${derived}`}
                variant="ghost"
                onClick={() => setTypedFolder(undefined)}
              >
                <Undo2 aria-hidden />
              </IconButton>
            )}
          </div>
          <p id={`${id}-folder-state`} role="status" className="text-sm">
            {folderState !== undefined ? (
              <span className="text-destructive">{folderState}</span>
            ) : (
              free && (
                <span className="text-status-success flex items-center gap-1">
                  <Check aria-hidden className="size-3.5" /> Libre dans le dépôt
                </span>
              )
            )}
          </p>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-branch`}>Branche</FieldLabel>
          <Select
            id={`${id}-branch`}
            value={branch ?? ""}
            className="font-mono"
            disabled={branches.length === 0}
            aria-describedby={`${id}-branch-hint`}
            onChange={(changed) => setChosenBranch(changed.target.value)}
          >
            {branches.map((candidate) => (
              <option key={candidate} value={candidate} disabled={locked.has(candidate)}>
                {locked.has(candidate) ? `${candidate} (protégée)` : candidate}
              </option>
            ))}
          </Select>
          <FieldDescription id={`${id}-branch-hint`}>
            {noBranch
              ? "Toutes les branches sont protégées : créez-en une depuis l'éditeur."
              : "Ses fichiers vont dans les changements de cette branche."}
          </FieldDescription>
        </Field>
        <RadioGroup aria-labelledby={`${id}-type`} value="api" className="flex flex-col gap-2">
          <span id={`${id}-type`} className="text-sm font-medium">
            Type
          </span>
          <Radio.Root
            value="api"
            aria-describedby={`${id}-type-api`}
            className="group flex cursor-default items-start gap-3 rounded-lg border bg-background p-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary forced-colors:data-checked:border-[Highlight]"
          >
            <Server aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium">API (NestJS)</span>
              <span id={`${id}-type-api`} className="text-sm text-muted-foreground">
                Workflows, événements et tables, sur NestJS.
              </span>
            </span>
          </Radio.Root>
        </RadioGroup>
        <Field data-invalid={portError !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-port`}>Port en local</FieldLabel>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Input
              id={`${id}-port`}
              value={port}
              inputMode="numeric"
              autoComplete="off"
              className="w-28 font-mono"
              aria-invalid={portError !== undefined}
              aria-describedby={`${id}-port-hint`}
              onChange={(changed) => setTypedPort(changed.target.value)}
            />
            <span
              id={`${id}-port-hint`}
              className="text-sm text-muted-foreground"
              title={takenPorts.map((each) => `${each} : ${taken.get(each)}`).join(" · ")}
            >
              {!portsRead
                ? "Lecture des ports pris…"
                : takenPorts.length === 0
                  ? "Aucun n'est pris dans apps/."
                  : takenPorts.length === 1
                    ? `${takenPorts[0]} est pris`
                    : `${listOf(takenPorts.map(String))} sont pris`}
            </span>
          </div>
          {portError !== undefined && <FieldError>{portError}</FieldError>}
        </Field>
        <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
          <AppWindow aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0">
            Crée <code className="font-mono">apps/{folder === "" ? "…" : folder}</code> à partir du
            modèle d'API du projet. Les fichiers partent dans vos changements ; rien n'est commité
            tout seul.
          </p>
        </div>
        <FormError
          message={
            full
              ? `Le projet a déjà ${MAX_APPLICATIONS} applications, le plus que l'outil tient : supprimez-en une qui n'a plus de dossier.`
              : general
          }
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={sending || full || noBranch}>
            {sending ? "Création…" : "Créer l'application"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
