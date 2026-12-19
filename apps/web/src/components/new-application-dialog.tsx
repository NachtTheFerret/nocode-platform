import { Dialog } from "@base-ui/react/dialog";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import {
  createApplicationSchema,
  MAX_APPLICATIONS,
  type NewApplicationKind,
  slugOf,
} from "@repo/schemas";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AppWindow, Check, FolderPlus, Server, Undo2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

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
import { i18n } from "#src/i18n/i18n";
import { listOf } from "#src/lib/format";
import { projectEditorLink } from "#src/lib/links";

// « Nouvelle application » (mockup F-application-nouvelle, lot 3 of the big test): the folder
// apps/<dossier> made from the model of an API, as drafts of a branch; the application is « À
// venir » until the default branch has its folder.

/**
 * The models an API is made from, in the order offered: the tool's own first (ADR 0032). Their
 * names are those of the frameworks, said as they are in every language.
 */
const KINDS = [
  { kind: "nestjs", label: "API (NestJS)", hint: "newApplication.apiHint" },
  { kind: "fastapi", label: "API (FastAPI)", hint: "newApplication.fastapiHint" },
] as const satisfies readonly { kind: NewApplicationKind; label: string; hint: string }[];

/** The port where the first application of a project listens on a developer's machine. */
const FIRST_PORT = 3000;

/** The port an `.env.example` gives its application: its line PORT=. */
const portOf = (text: string) => {
  const found = /^PORT=(\d+)\s*$/m.exec(text);
  return found ? Number(found[1]) : undefined;
};

const notFound = (error: unknown) => (error as { status?: number } | null)?.status === 404;

type FieldName = "name" | "slug" | "port";

/** Why the server refused, said on the field it is about when it is about one. */
function refusalOf(error: unknown, folder: string, branch: string) {
  const failed = error as Error & { status?: number; info?: { problem?: string } };
  const message = errorMessage(failed);
  if (failed.status === 409 && failed.info?.problem === undefined) {
    if (/application named/.test(message)) {
      return { field: "name" as const, text: i18n.t("projects:newApplication.nameTaken") };
    }
    if (/identifier is/.test(message)) {
      return { field: "slug" as const, text: i18n.t("projects:newApplication.folderOwned") };
    }
    if (/applications already/.test(message)) {
      return {
        text: i18n.t("projects:newApplication.full", { max: MAX_APPLICATIONS }),
      };
    }
  }
  if (failed.info?.problem === "file_exists") {
    return {
      field: "slug" as const,
      text: i18n.t("projects:newApplication.folderDrafts", { folder, branch }),
    };
  }
  return { text: i18n.t("projects:newApplication.refused", { reason: repositoryRefusal(error) }) };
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
  const { t } = useTranslation(["projects", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [typedFolder, setTypedFolder] = useState<string>();
  const [typedPort, setTypedPort] = useState<string>();
  const [chosenBranch, setChosenBranch] = useState<string>();
  const [kind, setKind] = useState<NewApplicationKind>("nestjs");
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
    kind,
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
    ? t("newApplication.folderOf", { name: ownedBy.name })
    : onBranch
      ? t("newApplication.folderOnBranch", { folder, branch })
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
    setKind("nestjs");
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
          <Dialog.Title className="text-base font-semibold">{t("applications.new")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="newApplication.hint"
              components={{ code: <code className="font-mono" /> }}
            />
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex flex-col gap-4"
      >
        <Field data-invalid={nameError !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-name`}>{t("common:fields.name")}</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            placeholder={t("newApplication.namePlaceholder")}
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
            <Trans
              t={t}
              i18nKey="newApplication.folder"
              components={{ span: <span className="font-normal text-muted-foreground" /> }}
            />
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
                label={t("newApplication.folderBack", { folder: derived })}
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
                  <Check aria-hidden className="size-3.5" /> {t("newApplication.free")}
                </span>
              )
            )}
          </p>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-branch`}>{t("common:fields.branch")}</FieldLabel>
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
                {locked.has(candidate)
                  ? t("common:branchProtected", { branch: candidate })
                  : candidate}
              </option>
            ))}
          </Select>
          <FieldDescription id={`${id}-branch-hint`}>
            {noBranch ? t("newApplication.allProtected") : t("newApplication.branchHint")}
          </FieldDescription>
        </Field>
        <RadioGroup
          aria-labelledby={`${id}-type`}
          value={kind}
          onValueChange={(value) => setKind(value as NewApplicationKind)}
          className="flex flex-col gap-2"
        >
          <span id={`${id}-type`} className="text-sm font-medium">
            {t("common:fields.type")}
          </span>
          {KINDS.map((each) => (
            <Radio.Root
              key={each.kind}
              value={each.kind}
              aria-describedby={`${id}-type-${each.kind}`}
              className="group flex cursor-default items-start gap-3 rounded-lg border bg-background p-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary forced-colors:data-checked:border-[Highlight]"
            >
              <Server aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium">{each.label}</span>
                <span id={`${id}-type-${each.kind}`} className="text-sm text-muted-foreground">
                  {t(each.hint)}
                </span>
              </span>
            </Radio.Root>
          ))}
        </RadioGroup>
        <Field data-invalid={portError !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-port`}>{t("newApplication.port")}</FieldLabel>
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
              title={takenPorts
                .map((each) =>
                  t("common:labelled", { label: String(each), text: taken.get(each) ?? "" }),
                )
                .join(" · ")}
            >
              {!portsRead
                ? t("newApplication.readingPorts")
                : takenPorts.length === 0
                  ? t("newApplication.noPortTaken")
                  : t("newApplication.portsTaken", {
                      count: takenPorts.length,
                      ports: listOf(takenPorts.map(String)),
                    })}
            </span>
          </div>
          {portError !== undefined && <FieldError>{portError}</FieldError>}
        </Field>
        <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
          <AppWindow aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0">
            <Trans
              t={t}
              i18nKey={
                kind === "nestjs" ? "newApplication.creates" : "newApplication.createsFastapi"
              }
              values={{ folder: folder === "" ? "…" : folder }}
              components={{ code: <code className="font-mono" /> }}
            />
          </p>
        </div>
        <FormError message={full ? t("newApplication.full", { max: MAX_APPLICATIONS }) : general} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || full || noBranch}>
            {sending ? t("common:creating") : t("newApplication.create")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
