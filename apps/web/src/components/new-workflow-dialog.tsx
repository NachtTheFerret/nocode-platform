import { Dialog } from "@base-ui/react/dialog";
import {
  checkNewWorkflow,
  controllerOf,
  createWorkflow,
  defaultStatusOf,
  isSlug,
  decoratorPathOf,
  NEW_ROUTE_METHODS,
  NEW_ROUTE_STATUSES,
  type NewRouteMethod,
  type NewRouteStatus,
  type NewWorkflow,
  pathParametersOf,
  sameRoute,
  servesOperations,
  slugOf,
  workflowPathOf,
} from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, Globe, Workflow, Zap } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import {
  readShown,
  saveCreation,
  settledFile,
  sourceOf,
  useNearestModule,
  useSourceFolders,
} from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { fileName, folderOf } from "#src/lib/files";

// « Nouveau workflow » (mockup V3-nouvel-element, lot 8 of the big test): its file in a folder of
// an application, its class in the providers of the nearest module, and, for a request, its route
// in the controller of that module, made when it has none. Saved as drafts, all or none.

/** What the parameters of a path become, or how one is written while it has none (J34). */
function parametersSaid(parameters: string[]) {
  if (parameters.length === 0) {
    return "Un paramètre s'écrit :nom, entre deux / : /chantiers/:id/terminer.";
  }
  const named = parameters.map((name) => `:${name}`);
  const list =
    named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} et ${named.at(-1)}`;
  return named.length === 1
    ? `${list} devient un champ texte de l'entrée du workflow, que la route lit dans le chemin.`
    : `${list} deviennent des champs texte de l'entrée du workflow, que la route lit dans le chemin.`;
}

/** The name of each code a route may answer, as HTTP gives it. */
const STATUS_NAMES: Record<NewRouteStatus, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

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
  /**
   * The folder it goes in at first: the one last gone to in the explorer, or that of the file
   * open. Another of its application can be chosen in the window.
   */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const queryClient = useQueryClient();
  const ids = {
    folder: useId(),
    name: useId(),
    slug: useId(),
    method: useId(),
    path: useId(),
    status: useId(),
    event: useId(),
  };
  const [chosenFolder, setChosenFolder] = useState<string>();
  const place = chosenFolder ?? folder;
  const [name, setName] = useState("");
  const [typedSlug, setTypedSlug] = useState<string>();
  const [trigger, setTrigger] = useState<"http" | "event">("http");
  const [method, setMethod] = useState<NewRouteMethod>("POST");
  // Nest's own until another is chosen: a method changed then gives its own (J41).
  const [chosenStatus, setChosenStatus] = useState<NewRouteStatus>();
  const status = chosenStatus ?? defaultStatusOf(method);
  const [typedPath, setTypedPath] = useState<string>();
  const [eventName, setEventName] = useState<string>();
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  const slug = typedSlug ?? slugOf(name);
  const routePath = typedPath ?? `/${slug}`;

  const index = useIndexWithDrafts(projectId, branch, { enabled: open });
  const elements = index.data?.elements ?? [];
  const folders = useSourceFolders({ projectId, branch, folder, drafts, open });
  const { app, entries, modulePath, module, placeProblem } = useNearestModule({
    projectId,
    branch,
    folder: place,
    drafts,
    open,
    nothing: "rien ne fournirait le workflow",
  });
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

  const controller =
    trigger === "http" && module.data && modulePath
      ? controllerOf({ path: modulePath, text: module.data.text })
      : undefined;

  const workflow: NewWorkflow = {
    folder: place,
    slug,
    name,
    trigger:
      trigger === "http"
        ? { type: "http", method, path: routePath, status }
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
            known.trigger.path !== undefined &&
            sameRoute(known.trigger.path, routePath),
        )
      : undefined;

  const takenPath = routeTakenBy?.trigger.type === "http" ? routeTakenBy.trigger.path : undefined;

  // What the fields say wrong: once Créer was asked.
  const problem =
    trigger === "event" && event === undefined
      ? "Cette application n'a aucun événement : choisissez Requête HTTP."
      : (checkNewWorkflow(workflow) ??
        (takenBy ? `Le slug ${slug} est déjà celui de ${takenBy.path}.` : undefined) ??
        ((entries ?? []).some((entry) => entry.path === file) ||
        drafts.drafts.some((draft) => draft.path === file)
          ? `${fileName(file)} existe déjà dans ce dossier.`
          : undefined) ??
        (routeTakenBy
          ? `${method} ${routePath} est déjà la route de ${routeTakenBy.slug ?? routeTakenBy.path}${
              takenPath === routePath
                ? "."
                : `, ${takenPath} : pour le serveur, c'est le même chemin, quel que soit le nom de ses paramètres.`
            }`
          : undefined) ??
        (controller && "refused" in controller ? controller.refused : undefined));

  const reset = () => {
    setChosenFolder(undefined);
    setName("");
    setTypedSlug(undefined);
    setTrigger("http");
    setMethod("POST");
    setChosenStatus(undefined);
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
      const moduleSettled = await settledFile(projectId, branch, modulePath);
      if ("failure" in moduleSettled) {
        setFailure(moduleSettled.failure);
        return;
      }
      const moduleNow = moduleSettled.shown;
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
      const controllerSettled = place && (await settledFile(projectId, branch, place.path));
      if (controllerSettled && "failure" in controllerSettled) {
        setFailure(controllerSettled.failure);
        return;
      }
      const controllerNow = controllerSettled ? controllerSettled.shown : null;
      // Its route reads its name and documentation in its decorator where the project serves
      // `operationOf`; one made before it, or a decorator that does not read, gets none.
      const documented =
        place !== undefined &&
        (await readShown(projectId, branch, decoratorPathOf(workflow.folder)).then(
          (shown) => shown !== null && servesOperations(shown.text),
          () => false,
        ));
      const created = createWorkflow(
        workflow,
        { path: modulePath, text: moduleNow.text },
        place && { ...place, text: controllerNow?.text },
        { documented },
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
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: created.files,
        read,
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
        <Workflow aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">Nouveau workflow</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            Dans{" "}
            <code className="font-mono break-all">
              {place === "" ? "la racine du dépôt" : `${place}/`}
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
          // The answer beside the path: a row more, and the window went past a screen 800 px high,
          // which it does not scroll.
          <div className="grid grid-cols-[8rem_minmax(0,1fr)_10rem] gap-3">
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
                aria-describedby={`${ids.path}-hint`}
                onChange={(changed) => setTypedPath(changed.target.value)}
              />
              <FieldDescription id={`${ids.path}-hint`}>
                {parametersSaid(pathParametersOf(routePath))}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={ids.status}>Réponse</FieldLabel>
              <Select
                id={ids.status}
                value={String(status)}
                className="font-mono"
                aria-describedby={`${ids.status}-hint`}
                onChange={(changed) =>
                  setChosenStatus(Number(changed.target.value) as NewRouteStatus)
                }
              >
                {NEW_ROUTE_STATUSES.map((code) => (
                  <option key={code} value={code}>
                    {code} {STATUS_NAMES[code]}
                  </option>
                ))}
              </Select>
              <FieldDescription id={`${ids.status}-hint`}>
                {status === 204
                  ? "Ce que rend le workflow ne part pas."
                  : `${defaultStatusOf(method)} par défaut pour un ${method}.`}
              </FieldDescription>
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
        {/* Beside what it decides: the module that provides the workflow, and serves its route. */}
        {folders.length > 0 && (
          <Field>
            <FieldLabel htmlFor={ids.folder}>Dossier</FieldLabel>
            <Select
              id={ids.folder}
              value={place}
              className="font-mono"
              disabled={sending}
              onChange={(changed) => setChosenFolder(changed.target.value)}
            >
              {/* Named from its application, which the window says above. */}
              {folders.map((path) => (
                <option key={path} value={path}>
                  {`${path.slice(folderOf(sourceOf(path) ?? path).length + 1)}/`}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {/* Its file once it has a name: « Crée .workflow.ts » said nothing. */}
        {modulePath && module.data && isSlug(slug) && (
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
