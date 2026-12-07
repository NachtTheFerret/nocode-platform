import { Dialog } from "@base-ui/react/dialog";
import {
  checkNewWorkflow,
  controllerOf,
  createWorkflow,
  isSlug,
  NEW_ROUTE_METHODS,
  type NewRouteMethod,
  type NewWorkflow,
  slugOf,
  workflowPathOf,
} from "@repo/element-index";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, Globe, Workflow, Zap } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import {
  formatRepositoryFile,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  getReadRepositoryTreeQueryOptions,
  readDraft,
  readRepositoryFile,
  saveDrafts,
  useReadElementIndex,
} from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { draftQueue } from "#src/lib/draft-queue";
import { fileName, folderOf } from "#src/lib/files";

// « Nouveau workflow » (mockup V3-nouvel-element, lot 8 of the big test): its file in a folder of
// an application, its class in the providers of the nearest module, and, for a request, its route
// in the controller of that module, made when it has none. Saved as drafts, all or none.

/** A file as the editor shows it: its draft, or else the file of the branch; null when neither. */
async function readShown(projectId: string, branch: string, path: string) {
  // Its draft is asked, not looked for in the list, which may not know it yet: written over the
  // file of the branch, the draft would be lost.
  try {
    const draft = await readDraft(projectId, { branch, path });
    // A draft that deletes the file: it is not there.
    return draft.content === null
      ? null
      : { text: draft.content, base: draft.base, baseSha: draft.baseSha };
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
  }
  try {
    const file = await readRepositoryFile(projectId, { branch, path });
    return file.encoding === "utf-8" && typeof file.content === "string"
      ? { text: file.content, base: file.commit, baseSha: file.sha as string | null }
      : null;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

/** `apps/api/src/orders` gives `apps/api/src` and the folders up to it, the nearest first. */
function foldersUpToSource(folder: string) {
  const root = /^apps\/[^/]+\/src(?=\/|$)/.exec(folder)?.[0];
  if (root === undefined) return { root, folders: [] };
  const folders: string[] = [];
  for (let at = folder; at !== root; at = folderOf(at)) folders.push(at);
  folders.push(root);
  return { root, folders };
}

export function NewWorkflowDialog({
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
  /** The folder it goes in: the one last gone to in the explorer, or that of the file open. */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const queryClient = useQueryClient();
  const ids = {
    name: useId(),
    slug: useId(),
    method: useId(),
    path: useId(),
    event: useId(),
  };
  const [name, setName] = useState("");
  const [typedSlug, setTypedSlug] = useState<string>();
  const [trigger, setTrigger] = useState<"http" | "event">("http");
  const [method, setMethod] = useState<NewRouteMethod>("POST");
  const [typedPath, setTypedPath] = useState<string>();
  const [eventName, setEventName] = useState<string>();
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  const slug = typedSlug ?? slugOf(name);
  const routePath = typedPath ?? `/${slug}`;

  const index = useReadElementIndex(
    projectId,
    { branch },
    { query: { enabled: open, staleTime: 30_000 } },
  );
  const elements = index.data?.elements ?? [];
  const { root, folders } = foldersUpToSource(folder);
  const app = root?.slice(0, -"/src".length);
  const inApp = (path: string) => app !== undefined && path.startsWith(`${app}/`);
  const workflows = elements.flatMap((element) => (element.kind === "workflow" ? [element] : []));
  // The events of its application: the engine of an application knows only its own.
  const events = elements
    .flatMap((element) =>
      element.kind === "event" &&
      element.name !== undefined &&
      element.declaredAs !== undefined &&
      inApp(element.path)
        ? [
            {
              name: element.name,
              variable: element.declaredAs,
              path: element.path,
              fields: element.fields,
            },
          ]
        : [],
    )
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const event = events.find((known) => known.name === eventName) ?? events[0];

  // The nearest module, from the folder up to the source of its application, by the trees the
  // explorer reads too: in a folder, the module named after it, or else the first.
  const trees = useQueries({
    queries: folders.map((path) =>
      getReadRepositoryTreeQueryOptions(
        projectId,
        { branch, path },
        { query: { enabled: open, staleTime: 30_000 } },
      ),
    ),
  });
  const treesFailed = trees.some((tree) => tree.data === undefined && tree.isError);
  const treesRead = trees.every((tree) => tree.data !== undefined);
  let modulePath: string | undefined;
  for (const [at, tree] of trees.entries()) {
    const modules = (tree.data?.entries ?? []).filter(
      (entry) => entry.type === "file" && entry.name.endsWith(".module.ts"),
    );
    const own = `${fileName(folders[at]!)}.module.ts`;
    const found = modules.find((entry) => entry.name === own) ?? modules[0];
    if (found) {
      modulePath = found.path;
      break;
    }
  }
  const module = useQuery({
    queryKey: ["new-workflow-module", projectId, branch, modulePath],
    queryFn: () => readShown(projectId, branch, modulePath!),
    enabled: open && modulePath !== undefined,
  });
  const controller =
    trigger === "http" && module.data && modulePath
      ? controllerOf({ path: modulePath, text: module.data.text })
      : undefined;

  const workflow: NewWorkflow = {
    folder,
    slug,
    name,
    trigger:
      trigger === "http"
        ? { type: "http", method, path: routePath }
        : { type: "event", event: event ?? { name: "", variable: "", path: "" } },
  };
  const file = workflowPathOf(workflow);
  const takenBy = workflows.find((known) => known.slug === slug);
  const routeTakenBy =
    trigger === "http"
      ? workflows.find(
          (known) =>
            inApp(known.path) &&
            known.trigger.type === "http" &&
            known.trigger.method === method &&
            known.trigger.path === routePath,
        )
      : undefined;

  // What stops it wherever it goes in this folder: said at once.
  const placeProblem =
    root === undefined
      ? "Choisissez dans l'explorateur un dossier d'une application : apps/<application>/src, ou un dossier en dessous."
      : treesFailed
        ? "Les dossiers au-dessus de celui-ci n'ont pas pu se lire : rouvrez la fenêtre."
        : treesRead && modulePath === undefined
          ? `Aucun module NestJS dans ${folder} ni au-dessus, jusqu'à ${root} : rien ne fournirait le workflow.`
          : module.isError
            ? `${modulePath} n'a pas pu se lire : ${repositoryRefusal(module.error)}`
            : module.data === null
              ? `${modulePath} ne se lit pas : un brouillon le supprime, ou ce n'est pas du texte.`
              : undefined;
  // What the fields say wrong: once Créer was asked.
  const problem =
    trigger === "event" && event === undefined
      ? "Cette application n'a aucun événement : choisissez Requête HTTP."
      : (checkNewWorkflow(workflow) ??
        (takenBy ? `Le slug ${slug} est déjà celui de ${takenBy.path}.` : undefined) ??
        ((trees[0]?.data?.entries ?? []).some((entry) => entry.path === file) ||
        drafts.drafts.some((draft) => draft.path === file)
          ? `${fileName(file)} existe déjà dans ce dossier.`
          : undefined) ??
        (routeTakenBy
          ? `${method} ${routePath} est déjà la route de ${routeTakenBy.slug ?? routeTakenBy.path}.`
          : undefined) ??
        (controller && "refused" in controller ? controller.refused : undefined));

  const reset = () => {
    setName("");
    setTypedSlug(undefined);
    setTrigger("http");
    setMethod("POST");
    setTypedPath(undefined);
    setEventName(undefined);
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
      // Read again as they are now, once what their panes save is saved: the module may have
      // changed since the window opened, and a save landing after would write over the new list.
      const moduleQueue = draftQueue(projectId, branch, modulePath);
      await moduleQueue.idle();
      // A save of the module that waits to be tried again would write over the new list once it
      // lands: nothing is created before it does.
      if (moduleQueue.unsaved()) {
        setFailure(`Le brouillon de ${modulePath} n'est pas enregistré : rien n'est créé avant.`);
        return;
      }
      const moduleNow = await readShown(projectId, branch, modulePath);
      if (!moduleNow) {
        setFailure(`${modulePath} ne se lit plus : rien n'est créé.`);
        return;
      }
      const place =
        trigger === "http" ? controllerOf({ path: modulePath, text: moduleNow.text }) : undefined;
      if (place && "refused" in place) {
        setFailure(place.refused);
        return;
      }
      if (place) {
        const controllerQueue = draftQueue(projectId, branch, place.path);
        await controllerQueue.idle();
        if (controllerQueue.unsaved()) {
          setFailure(`Le brouillon de ${place.path} n'est pas enregistré : rien n'est créé avant.`);
          return;
        }
      }
      const controllerNow = place ? await readShown(projectId, branch, place.path) : null;
      const created = createWorkflow(
        workflow,
        { path: modulePath, text: moduleNow.text },
        place && { ...place, text: controllerNow?.text },
      );
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      const read = new Map([
        [modulePath, moduleNow],
        ...(place && controllerNow ? [[place.path, controllerNow] as const] : []),
      ]);
      // Formatted as the project formats its files, as a visual edit is.
      const formatted = await Promise.all(
        created.files.map(async (written) => {
          const { content } = await formatRepositoryFile(projectId, {
            branch,
            path: written.path,
            content: written.text,
          });
          return { ...written, text: content };
        }),
      );
      const saved = await saveDrafts(projectId, {
        branch,
        drafts: formatted.map((written) => {
          const base = read.get(written.path);
          // A file it adds starts from the head the drafts were listed at: the server refuses it
          // if the branch has it since.
          return written.added || !base
            ? { path: written.path, content: written.text, base: drafts.head, baseSha: null }
            : { path: written.path, content: written.text, base: base.base, baseSha: base.baseSha };
        }),
      });
      for (const draft of saved.drafts) {
        queryClient.setQueryData(
          getReadDraftQueryKey(projectId, { branch, path: draft.path }),
          draft,
        );
      }
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(projectId, { branch }),
      });
      void queryClient.invalidateQueries({ queryKey: ["new-workflow-module"] });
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
        <Workflow aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">Nouveau workflow</Dialog.Title>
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
            autoComplete="off"
            placeholder="Prévenir le transporteur"
            onChange={(changed) => setName(changed.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.slug}>Slug</FieldLabel>
          <Input
            id={ids.slug}
            value={slug}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${ids.slug}-hint`}
            onChange={(changed) => setTypedSlug(changed.target.value)}
          />
          <FieldDescription
            id={`${ids.slug}-hint`}
            className="flex flex-wrap justify-between gap-x-3"
          >
            <span>
              {typedSlug === undefined
                ? "Tiré du nom ; vous pouvez le changer."
                : "Les runs et le journal connaissent le workflow par lui."}
            </span>
            {takenBy ? (
              <span className="text-destructive">Déjà le slug de {fileName(takenBy.path)}</span>
            ) : (
              isSlug(slug) &&
              index.data && (
                <span className="text-status-success flex items-center gap-1">
                  <Check aria-hidden className="size-3.5" /> Libre dans le projet
                </span>
              )
            )}
          </FieldDescription>
        </Field>
        <div className="flex flex-col gap-2">
          {/* The group says its own name: this one is for the eye. */}
          <span aria-hidden className="text-sm font-medium">
            Déclencheur
          </span>
          <Segmented
            label="Déclencheur"
            value={trigger}
            options={[
              { value: "http", label: "Requête HTTP", icon: <Globe aria-hidden /> },
              { value: "event", label: "Événement", icon: <Zap aria-hidden /> },
            ]}
            onChange={setTrigger}
            className="self-start"
          />
        </div>
        {trigger === "http" ? (
          <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
            <Field>
              <FieldLabel htmlFor={ids.method}>Méthode</FieldLabel>
              <Select
                id={ids.method}
                value={method}
                className="font-mono"
                onChange={(changed) => setMethod(changed.target.value as NewRouteMethod)}
              >
                {NEW_ROUTE_METHODS.map((each) => (
                  <option key={each} value={each}>
                    {each}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor={ids.path}>Chemin</FieldLabel>
              <Input
                id={ids.path}
                value={routePath}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                onChange={(changed) => setTypedPath(changed.target.value)}
              />
            </Field>
          </div>
        ) : (
          <Field>
            <FieldLabel htmlFor={ids.event}>Événement</FieldLabel>
            <Select
              id={ids.event}
              value={event?.name ?? ""}
              className="font-mono"
              disabled={events.length === 0}
              aria-describedby={`${ids.event}-hint`}
              onChange={(changed) => setEventName(changed.target.value)}
            >
              {events.map((known) => (
                <option key={known.path} value={known.name}>
                  {known.name}
                </option>
              ))}
            </Select>
            <FieldDescription id={`${ids.event}-hint`}>
              {event === undefined
                ? index.data
                  ? "Cette application n'a aucun événement."
                  : "Lecture des événements…"
                : event.fields.length > 0
                  ? `Le workflow reçoit la charge de l'événement : ${event.fields.join(", ")}.`
                  : "Le workflow reçoit la charge de l'événement."}
            </FieldDescription>
          </Field>
        )}
        {modulePath && module.data && (
          <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <FilePlus aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0">
              Crée <code className="font-mono">{fileName(file)}</code> et l'ajoute aux providers de{" "}
              <code className="font-mono">{fileName(modulePath)}</code>.
              {controller &&
                !("refused" in controller) &&
                (controller.listed ? (
                  <>
                    {" "}
                    Sa route va dans <code className="font-mono">{fileName(controller.path)}</code>.
                  </>
                ) : (
                  <>
                    {" "}
                    Crée aussi <code className="font-mono">{fileName(controller.path)}</code>, qui
                    sert sa route, et l'ajoute aux controllers du module.
                  </>
                ))}{" "}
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
