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
import { useTranslation, Trans } from "react-i18next";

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
import { i18n } from "#src/i18n/i18n";
import { fileName, folderOf } from "#src/lib/files";
import { listOf } from "#src/lib/format";

// « Nouveau workflow » (mockup V3-nouvel-element, lot 8 of the big test): its file in a folder of
// an application, its class in the providers of the nearest module, and, for a request, its route
// in the controller of that module, made when it has none. Saved as drafts, all or none.

/** What the parameters of a path become, or how one is written while it has none (J34). */
function parametersSaid(parameters: string[]) {
  if (parameters.length === 0) {
    return i18n.t("creating:workflow.parameterHint");
  }
  return i18n.t("creating:workflow.parameters", {
    count: parameters.length,
    names: listOf(parameters.map((name) => `:${name}`)),
  });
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
  const { t } = useTranslation(["creating", "common"]);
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
    nothing: t("workflow.nothing"),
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
      ? t("workflow.noEvent")
      : (checkNewWorkflow(workflow) ??
        (takenBy ? t("workflow.slugTaken", { slug, path: takenBy.path }) : undefined) ??
        ((entries ?? []).some((entry) => entry.path === file) ||
        drafts.drafts.some((draft) => draft.path === file)
          ? t("workflow.fileExists", { file: fileName(file) })
          : undefined) ??
        (routeTakenBy
          ? t(takenPath === routePath ? "workflow.routeTaken" : "workflow.sameRoute", {
              route: `${method} ${routePath}`,
              owner: routeTakenBy.slug ?? routeTakenBy.path,
              path: takenPath,
            })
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
        setFailure(t("gone", { path: modulePath }));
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
      setFailure(t("failed", { reason: repositoryRefusal(error) }));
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
          <Dialog.Title className="text-base font-semibold">{t("workflow.title")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            {place === "" ? (
              t("inRoot")
            ) : (
              <Trans
                t={t}
                i18nKey="in"
                values={{ path: `${place}/` }}
                components={{ path: <code className="font-mono break-all" /> }}
              />
            )}
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex flex-col gap-4"
      >
        <Field>
          <FieldLabel htmlFor={ids.name}>{t("name")}</FieldLabel>
          <Input
            id={ids.name}
            value={name}
            autoComplete="off"
            placeholder={t("workflow.example")}
            onChange={(changed) => setName(changed.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.slug}>{t("workflow.slug")}</FieldLabel>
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
              {typedSlug === undefined ? t("workflow.slugFromName") : t("workflow.slugHint")}
            </span>
            {takenBy ? (
              <span className="text-destructive">
                {t("workflow.slugOf", { file: fileName(takenBy.path) })}
              </span>
            ) : (
              isSlug(slug) &&
              index.data && (
                <span className="text-status-success flex items-center gap-1">
                  <Check aria-hidden className="size-3.5" /> {t("free")}
                </span>
              )
            )}
          </FieldDescription>
        </Field>
        <div className="flex flex-col gap-2">
          {/* The group says its own name: this one is for the eye. */}
          <span aria-hidden className="text-sm font-medium">
            {t("workflow.trigger")}
          </span>
          <Segmented
            label={t("workflow.trigger")}
            value={trigger}
            options={[
              { value: "http", label: t("workflow.request"), icon: <Globe aria-hidden /> },
              { value: "event", label: t("workflow.event"), icon: <Zap aria-hidden /> },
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
              <FieldLabel htmlFor={ids.method}>{t("workflow.method")}</FieldLabel>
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
              <FieldLabel htmlFor={ids.path}>{t("workflow.path")}</FieldLabel>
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
              <FieldLabel htmlFor={ids.status}>{t("workflow.response")}</FieldLabel>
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
                  ? t("workflow.noContent")
                  : t("workflow.defaultStatus", { status: defaultStatusOf(method), method })}
              </FieldDescription>
            </Field>
          </div>
        ) : (
          <Field>
            <FieldLabel htmlFor={ids.event}>{t("workflow.event")}</FieldLabel>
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
                  ? t("workflow.noEvents")
                  : t("workflow.readingEvents")
                : event.fields.length > 0
                  ? t("workflow.receivesFields", { fields: event.fields.join(", ") })
                  : t("workflow.receives")}
            </FieldDescription>
          </Field>
        )}
        {/* Beside what it decides: the module that provides the workflow, and serves its route. */}
        {folders.length > 0 && (
          <Field>
            <FieldLabel htmlFor={ids.folder}>{t("workflow.folder")}</FieldLabel>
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
              <Trans
                t={t}
                i18nKey="workflow.creates"
                values={{ file: fileName(file), module: fileName(modulePath) }}
                components={{
                  file: <code className="font-mono" />,
                  module: <code className="font-mono" />,
                }}
              />
              {controller && !("refused" in controller) && (
                <>
                  {" "}
                  <Trans
                    t={t}
                    i18nKey={controller.listed ? "workflow.routeIn" : "workflow.newController"}
                    values={{ file: fileName(controller.path) }}
                    components={{ file: <code className="font-mono" /> }}
                  />
                </>
              )}{" "}
              {t("asDraft")}
            </p>
          </div>
        )}
        <FormError message={shown} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || placeProblem !== undefined || !module.data}>
            {sending ? t("common:creating") : t("create")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
