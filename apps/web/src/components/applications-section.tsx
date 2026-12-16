import { Popover } from "@base-ui/react/popover";
import { MAX_APPLICATIONS, renameApplicationSchema } from "@repo/schemas";
import { AppWindow, Check, FolderPlus, FolderX, GripVertical, Plus, Server } from "lucide-react";
import { type DragEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { deleteApplication, renameApplication } from "#src/api/generated/api";
import type { Application, ApplicationsRead, Project } from "#src/api/generated/api.schemas";
import { ConfirmDeletion } from "#src/components/confirm-deletion";
import { FormError } from "#src/components/form";
import { NewApplicationDialog } from "#src/components/new-application-dialog";
import { refusalOf, type WriteProject } from "#src/components/project-writes";
import { RemoveApplication } from "#src/components/remove-application";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { byGroup } from "#src/lib/application-groups";
import { cn } from "#src/lib/utils";

/** A group of the table: a name, or the applications on their own (`null`). */
type Group = string | null;

/** A change of an application: its name, and its group. */
interface Change {
  application: Application;
  name: string;
  group: Group;
}

/** The first of `name`, `name 2`, `name 3`… not in `taken`. */
function freeName(name: string, taken: ReadonlySet<string>) {
  let free = name;
  for (let n = 2; taken.has(free); n += 1) free = `${name} ${n}`;
  return free;
}

/** The names of the environments that deploy an application, in their order. */
function deployedIn(project: Project, applicationId: string) {
  return project.environments.filter((environment) =>
    environment.deployments.some((deployment) => deployment.applicationId === applicationId),
  );
}

/**
 * The applications of a project, as the folders apps/* of its repository give them, in a table by
 * group (F-reglages-general): those on their own first, then each group by its name. A name is
 * saved as its field is left, a group as an application is dropped in it, or chosen from the list
 * of its handle: no « Enregistrer ».
 */
export function ApplicationsSection({
  project,
  read,
  isError,
  write,
}: {
  project: Project;
  /** The last read of the folders apps/*, once there is one. */
  read: ApplicationsRead | undefined;
  isError: boolean;
  write: WriteProject;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // The groups no application is in: made by « Nouveau groupe », or left by their last one. They
  // stay until the page closes, to drop an application in: a group is only a name the
  // applications share.
  const [empty, setEmpty] = useState<string[]>([]);
  // The group whose name takes the focus: one just made, its name selected, or just renamed.
  const [naming, setNaming] = useState<{ group: string; select: boolean }>();
  const [pending, setPending] = useState(0);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [dragging, setDragging] = useState<Application>();
  const [dropOn, setDropOn] = useState<{ group: Group }>();
  const [creating, setCreating] = useState(false);

  const filed = byGroup(project.applications);
  const named = [...new Set([...filed.flatMap(({ group }) => group ?? []), ...empty])].toSorted(
    (a, b) => a.localeCompare(b),
  );
  const groups: { group: Group; applications: Application[] }[] = [null, ...named].map((group) => ({
    group,
    applications: filed.find((candidate) => candidate.group === group)?.applications ?? [],
  }));
  const deletable = (application: Application) =>
    application.missingSince !== null || read?.problem === "no_repository";
  // Where a folder still there is deleted from: the branch the work is done on.
  const workBranch = read?.problem === null ? (read.devBranch ?? read.branch) : null;
  const actions = project.applications.some(
    (application) => deletable(application) || workBranch !== null,
  );
  const columns = actions ? 4 : 3;

  /** Sends the changes one after the other: why the first one refused was refused, if one was. */
  const save = async (changes: Change[]) => {
    setFailure(undefined);
    setSaved(false);
    setPending((count) => count + 1);
    try {
      for (const { application, name, group } of changes) {
        const renamed = await renameApplication(project.id, application.id, { name, group });
        write(project.id, (current) => ({
          ...current,
          applications: current.applications.map((candidate) =>
            candidate.id === renamed.id ? renamed : candidate,
          ),
        }));
      }
      setSaved(true);
      return undefined;
    } catch (failed) {
      return refusalOf(failed as Error & { status?: number });
    } finally {
      setPending((count) => count - 1);
    }
  };

  const move = async (application: Application, group: Group) => {
    const from = application.group ?? null;
    if (from === group) {
      return;
    }
    const refused = await save([{ application, name: application.name, group }]);
    if (refused !== undefined) {
      setFailure(t("applications.notMoved", { name: application.name, reason: refused }));
      return;
    }
    const left =
      from !== null &&
      !project.applications.some(
        (candidate) => candidate.id !== application.id && candidate.group === from,
      );
    setEmpty((current) => [...current.filter((name) => name !== group), ...(left ? [from] : [])]);
  };

  const renameGroup = async (from: string, to: string): Promise<string | undefined> => {
    const members = project.applications.filter((application) => application.group === from);
    if (members.length > 0) {
      const refused = await save(
        members.map((application) => ({ application, name: application.name, group: to })),
      );
      if (refused !== undefined) {
        return refused;
      }
    }
    setEmpty((current) => [
      ...current.filter((name) => name !== from && name !== to),
      ...(members.length === 0 ? [to] : []),
    ]);
    return undefined;
  };

  return (
    <section
      id="applications"
      aria-labelledby={`${id}-apps`}
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2
          ref={heading}
          id={`${id}-apps`}
          tabIndex={-1}
          className="text-base font-semibold outline-none"
        >
          {t("common:nav.applications")}
        </h2>
        <p role="status" className="text-sm text-muted-foreground">
          {pending > 0 ? t("common:saving") : saved ? t("common:saved") : ""}
        </p>
        <p className="ml-auto text-sm text-muted-foreground">
          {t("applications.count", { count: project.applications.length, max: MAX_APPLICATIONS })}
        </p>
        {/* Without a repository, no folder to make: its applications come with it. */}
        {read !== undefined && read.problem !== "no_repository" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-center"
            onClick={() => setCreating(true)}
          >
            <Plus aria-hidden />
            {t("applications.new")}
          </Button>
        )}
      </div>
      <NewApplicationDialog
        project={project}
        open={creating}
        onOpenChange={setCreating}
        write={write}
      />
      <ApplicationsSource read={read} isError={isError} count={project.applications.length} />
      <FormError message={failure} />
      {project.applications.length > 0 && (
        <>
          {/* Positioned, so that what is placed out of sight in it (the « Actions » header) scrolls
              with it rather than widening the page. */}
          <div className="relative min-w-0 overflow-x-auto rounded-xl border">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t("common:fields.name")}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t("common:fields.folder")}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t("common:fields.type")}
                  </th>
                  {actions && (
                    <th scope="col" className="px-3 py-2 font-medium">
                      <span className="sr-only">{t("common:fields.actions")}</span>
                    </th>
                  )}
                </tr>
              </thead>
              {groups.map(({ group, applications }) => {
                const target = dropOn !== undefined && dropOn.group === group;
                // Where the dragged application would land: not its own group.
                const landing =
                  target && dragging !== undefined && (dragging.group ?? null) !== group;
                // Takes what is dragged, on `dragenter` too: a browser refuses a drop when the event
                // just before it was not cancelled, and that is a `dragenter` each time the pointer
                // comes on another cell of the group, or the page moves one under it.
                const take = (event: DragEvent) => {
                  if (dragging === undefined) {
                    return;
                  }
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (!target) {
                    setDropOn({ group });
                  }
                };
                return (
                  <tbody
                    key={group ?? ""}
                    aria-label={
                      group === null ? t("common:noGroup") : t("common:groupNamed", { name: group })
                    }
                    data-drop={landing || undefined}
                    className="data-drop:[&>tr>*]:bg-primary/5"
                    onDragEnter={take}
                    onDragOver={take}
                    onDragLeave={(event) => {
                      if (
                        !(
                          event.relatedTarget instanceof Node &&
                          event.currentTarget.contains(event.relatedTarget)
                        )
                      ) {
                        // The group entered said so before this one was left: it stays.
                        setDropOn((current) => (current?.group === group ? undefined : current));
                      }
                    }}
                    onDrop={(event) => {
                      const application = dragging;
                      setDragging(undefined);
                      setDropOn(undefined);
                      if (application === undefined) {
                        return;
                      }
                      event.preventDefault();
                      void move(application, group);
                    }}
                  >
                    <tr>
                      <th
                        scope="rowgroup"
                        colSpan={columns}
                        className="border-t bg-muted/40 px-3 py-1.5 text-left text-xs font-medium text-muted-foreground"
                      >
                        {group === null ? (
                          t("common:noGroup")
                        ) : (
                          <GroupName
                            key={group}
                            group={group}
                            focus={naming?.group === group ? naming : undefined}
                            onFocused={() => setNaming(undefined)}
                            onRename={async (to, how) => {
                              const refused = await renameGroup(group, to);
                              if (refused === undefined && how === "enter") {
                                setNaming({ group: to, select: false });
                              }
                              return refused;
                            }}
                          />
                        )}
                      </th>
                    </tr>
                    {applications.map((application) => (
                      <ApplicationRow
                        key={application.id}
                        project={project}
                        application={application}
                        read={read}
                        deletable={deletable(application)}
                        workBranch={workBranch}
                        actions={actions}
                        groups={groups.map((candidate) => candidate.group)}
                        dragged={dragging?.id === application.id}
                        save={save}
                        write={write}
                        focusAfter={heading}
                        onMove={(to) => void move(application, to)}
                        onDragStart={() => setDragging(application)}
                        onDragEnd={() => {
                          setDragging(undefined);
                          setDropOn(undefined);
                        }}
                      />
                    ))}
                    {landing ? (
                      <tr>
                        <td colSpan={columns} className="border-t px-3 py-1.5">
                          <span className="block rounded-md border border-dashed border-primary px-3 py-1.5 text-xs text-primary">
                            {t("applications.willMove", {
                              name: dragging.name,
                              group: group === null ? t("common:noGroup") : group,
                            })}
                          </span>
                        </td>
                      </tr>
                    ) : (
                      applications.length === 0 && (
                        <tr>
                          <td
                            colSpan={columns}
                            className="border-t px-3 py-2 text-xs text-muted-foreground"
                          >
                            {t("applications.emptyGroup")}
                          </td>
                        </tr>
                      )
                    )}
                  </tbody>
                );
              })}
            </table>
          </div>
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                const name = freeName(t("applications.newGroup"), new Set(named));
                setEmpty((current) => [...current, name]);
                setNaming({ group: name, select: true });
              }}
            >
              <FolderPlus aria-hidden />
              {t("applications.newGroup")}
            </Button>
          </div>
        </>
      )}
      <UnrecognisedFolders project={project} read={read} />
    </section>
  );
}

/**
 * The name of a group, edited in place: saved on each of its applications as its field is left,
 * or on Enter. Escape gives back the name it had.
 */
function GroupName({
  group,
  focus,
  onFocused,
  onRename,
}: {
  group: string;
  focus: { select: boolean } | undefined;
  onFocused: () => void;
  onRename: (to: string, how: "enter" | "blur") => Promise<string | undefined>;
}) {
  const { t } = useTranslation("projects");
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(group);
  const [error, setError] = useState<string>();
  const sending = useRef(false);

  useEffect(() => {
    if (focus === undefined) {
      return;
    }
    field.current?.focus();
    if (focus.select) {
      field.current?.select();
    }
    onFocused();
  }, [focus, onFocused]);

  const commit = async (how: "enter" | "blur") => {
    const parsed = renameApplicationSchema.shape.group.safeParse(value);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    // A text in, a text out: the schema takes null only to take an application out of its group.
    const to = parsed.data!;
    if (to === group) {
      setValue(group);
      setError(undefined);
      return;
    }
    if (sending.current) {
      return;
    }
    sending.current = true;
    const refused = await onRename(to, how);
    sending.current = false;
    setError(refused);
  };

  return (
    <span className="flex flex-col gap-1">
      <Input
        ref={field}
        variant="inline"
        value={value}
        autoComplete="off"
        aria-label={t("applications.groupName")}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        className="h-6 w-full max-w-64 px-1.5 text-xs font-medium md:text-xs pointer-coarse:h-11"
        onChange={(event) => {
          setValue(event.target.value);
          setError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit("enter");
          } else if (event.key === "Escape") {
            setValue(group);
            setError(undefined);
          }
        }}
        onBlur={() => void commit("blur")}
      />
      {error !== undefined && (
        <span id={`${id}-error`} className="text-xs font-normal text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}

function ApplicationRow({
  project,
  application,
  read,
  deletable,
  workBranch,
  actions,
  groups,
  dragged,
  save,
  write,
  focusAfter,
  onMove,
  onDragStart,
  onDragEnd,
}: {
  project: Project;
  application: Application;
  read: ApplicationsRead | undefined;
  /** Whether it is deleted from here: its folder gone, or the project without a repository. */
  deletable: boolean;
  /** The branch its folder is deleted from while it is there; null without one read. */
  workBranch: string | null;
  /** Whether the table has a column of actions. */
  actions: boolean;
  /** The groups it can go to, in the order of the table. */
  groups: Group[];
  dragged: boolean;
  save: (changes: Change[]) => Promise<string | undefined>;
  write: WriteProject;
  focusAfter: RefObject<HTMLElement | null>;
  onMove: (group: Group) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const Icon = application.type === "web" ? AppWindow : Server;
  // Its folder gone, or no longer an application: why, as the last read says it.
  const missing = application.missingSince !== null;
  // Made here, its folder not yet on a branch read: « À venir », its name its own already.
  const upcoming = application.upcoming;
  const reason = read?.unrecognised.find((folder) => folder.folder === application.slug)?.reason;
  const environments = deployedIn(project, application.id);
  const keys = environments.filter((environment) =>
    environment.deployments.some(
      (deployment) => deployment.applicationId === application.id && deployment.keySetAt !== null,
    ),
  );
  return (
    <tr className={cn(dragged && "opacity-50")}>
      <th scope="row" className="border-t px-2 py-1.5 text-left align-top font-normal">
        <span className="flex items-start gap-1">
          <MoveHandle
            application={application}
            groups={groups}
            onMove={onMove}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
          />
          <Icon aria-hidden className="mt-2 size-4 shrink-0 text-muted-foreground" />
          {missing && !upcoming ? (
            // Nothing to rename while its folder is gone: it is deleted, or its folder comes back.
            <span className="px-1.5 py-1.5">{application.name}</span>
          ) : (
            <ApplicationName application={application} save={save} />
          )}
        </span>
      </th>
      {/* Wide enough that why a folder is missing reads in a few lines, the table scrolling. */}
      <td className="min-w-52 border-t px-3 py-1.5 align-top">
        <span className="block py-1.5 font-mono text-xs">apps/{application.slug}</span>
        {upcoming ? (
          <span className="flex items-start gap-1.5 pb-1.5 text-xs text-muted-foreground">
            <FolderPlus aria-hidden className="mt-px size-3.5 shrink-0" />
            <span>{t("applications.upcoming")}</span>
          </span>
        ) : (
          missing && (
            <span className="flex items-start gap-1.5 pb-1.5 text-xs text-status-waiting">
              <FolderX aria-hidden className="mt-px size-3.5 shrink-0" />
              <span>
                {reason === undefined
                  ? t(read?.devBranch ? "applications.folderGoneBoth" : "applications.folderGone", {
                      folder: application.slug,
                      branch: read?.branch ?? t("common:defaultBranch"),
                      dev: read?.devBranch,
                    })
                  : t("applications.unrecognised", { reason: t(`applications.reason.${reason}`) })}
              </span>
            </span>
          )
        )}
      </td>
      <td className="border-t px-3 py-1.5 align-top">
        <span className="flex items-center gap-2 py-1 text-xs">
          {application.type === "web" ? "Web" : "API"}
          {upcoming && (
            <span className="rounded border px-1.5 py-0.5 text-muted-foreground">
              {t("common:upcoming")}
            </span>
          )}
        </span>
      </td>
      {actions && (
        <td className="border-t px-2 py-1 text-right align-top">
          {!deletable && workBranch !== null && (
            <RemoveApplication project={project} application={application} branch={workBranch} />
          )}
          {deletable && (
            <ConfirmDeletion
              kind="application"
              name={application.name}
              label={t("applications.delete")}
              triggerLabel={t("applications.deleteNamed", { name: application.name })}
              triggerVariant="ghost"
              focusAfter={focusAfter}
              forgets={[
                ...(environments.length > 0
                  ? [
                      t("applications.forgets.addresses", {
                        count: environments.length,
                        names: environments.map((environment) => environment.name).join(", "),
                      }),
                    ]
                  : []),
                ...(keys.length > 0
                  ? [t("applications.forgets.keys", { count: keys.length })]
                  : []),
                t("applications.forgets.read"),
              ]}
              keeps={upcoming ? t("applications.keepsUpcoming") : t("applications.keeps")}
              again={keys.length > 0 ? t("applications.again") : undefined}
              onDelete={async () => {
                await deleteApplication(project.id, application.id).catch((failed: unknown) => {
                  if ((failed as { status?: number }).status !== 404) {
                    throw failed;
                  }
                });
                write(project.id, (current) => ({
                  ...current,
                  applications: current.applications.filter(
                    (candidate) => candidate.id !== application.id,
                  ),
                  environments: current.environments.map((environment) => ({
                    ...environment,
                    deployments: environment.deployments.filter(
                      (deployment) => deployment.applicationId !== application.id,
                    ),
                  })),
                }));
              }}
            />
          )}
        </td>
      )}
    </tr>
  );
}

/**
 * The name of an application, saved as its field is left, or on Enter; Escape gives back the name
 * it had. A refusal is said under it.
 */
function ApplicationName({
  application,
  save,
}: {
  application: Application;
  save: (changes: Change[]) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("projects");
  const id = useId();
  const [value, setValue] = useState(application.name);
  const [error, setError] = useState<string>();
  // The name as the project last gave it: the field follows it, unless something else is typed in.
  const [known, setKnown] = useState(application.name);
  const sending = useRef(false);
  if (known !== application.name) {
    setKnown(application.name);
    if (value === known) {
      setValue(application.name);
    }
  }

  const commit = async () => {
    const parsed = renameApplicationSchema.shape.name.safeParse(value);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    if (parsed.data === application.name) {
      setValue(application.name);
      setError(undefined);
      return;
    }
    if (sending.current) {
      return;
    }
    sending.current = true;
    const refused = await save([
      { application, name: parsed.data, group: application.group ?? null },
    ]);
    sending.current = false;
    if (refused === undefined) {
      setValue(parsed.data);
    }
    setError(refused);
  };

  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <Input
        variant="inline"
        value={value}
        autoComplete="off"
        aria-label={t("applications.nameOf", { folder: application.slug })}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        className="min-w-40 px-1.5"
        onChange={(event) => {
          setValue(event.target.value);
          setError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            setValue(application.name);
            setError(undefined);
          }
        }}
        onBlur={() => void commit()}
      />
      {error !== undefined && (
        <span id={`${id}-error`} className="px-1.5 text-xs text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}

/** A plain button of a popover's list: as an item of a menu, highlighted on hover and focus. */
const choice =
  "flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none select-none pointer-coarse:min-h-11 hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:inset-ring-1 focus-visible:inset-ring-ring disabled:opacity-60";

/**
 * The handle of a row: dragged, it carries its application to another group; pressed (a click,
 * Enter, Space), it lists the groups to send it to, as a keyboard moves it.
 */
function MoveHandle({
  application,
  groups,
  onMove,
  onDragStart,
  onDragEnd,
}: {
  application: Application;
  groups: Group[];
  onMove: (group: Group) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const here = application.group ?? null;
  return (
    <PopoverRoot>
      <Popover.Trigger
        // Not a <button>: Firefox drags none.
        nativeButton={false}
        render={
          <IconButton
            label={t("applications.move", { name: application.name })}
            nativeButton={false}
            render={<span />}
            className="mt-1 cursor-grab text-muted-foreground active:cursor-grabbing"
          />
        }
        // It opens on a click alone, which a drag never makes.
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", application.name);
          // The whole row goes with the pointer, not only its handle.
          const row = event.currentTarget.closest("tr");
          if (row) {
            event.dataTransfer.setDragImage(row, 16, 16);
          }
          onDragStart();
        }}
        onDragEnd={onDragEnd}
      >
        <GripVertical aria-hidden />
      </Popover.Trigger>
      <PopoverPopup
        label={t("applications.moveTo", { name: application.name })}
        className="min-w-52 p-1"
      >
        <p aria-hidden className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">
          {t("applications.moveToTitle")}
        </p>
        <ul className="flex flex-col">
          {groups.map((group) => (
            <li key={group ?? ""}>
              <Popover.Close
                render={
                  <button
                    type="button"
                    className={choice}
                    disabled={group === here}
                    aria-current={group === here || undefined}
                  />
                }
                onClick={() => onMove(group)}
              >
                <span className="min-w-0 flex-1 truncate">{group ?? t("common:noGroup")}</span>
                {group === here && <Check aria-hidden className="size-4 text-muted-foreground" />}
              </Popover.Close>
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </PopoverRoot>
  );
}

/**
 * Where the applications come from: the folders apps/* of the default branch and of Dev's, or why
 * they were not read again.
 */
function ApplicationsSource({
  read,
  isError,
  count,
}: {
  read: ApplicationsRead | undefined;
  isError: boolean;
  /** How many applications the project has. */
  count: number;
}) {
  const { t } = useTranslation(["projects", "common"]);
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p>
        {t(read?.devBranch ? "applications.readFromBoth" : "applications.readFrom", {
          branch: read?.branch ?? t("common:defaultBranch"),
          dev: read?.devBranch,
        })}
      </p>
      {read?.problem === null && count === 0 && read.unrecognised.length === 0 && (
        <p>{t("applications.noFolders")}</p>
      )}
      {read?.problem === "no_repository" && <p>{t("common:application.noRepository")}</p>}
      {(read?.problem === "executor_unavailable" || isError) && (
        <p role="status">{t("applications.stale")}</p>
      )}
    </div>
  );
}

/**
 * The folders of apps/* that are not applications, and why: those no application of the project
 * has (an application whose folder is no longer one says it in its own row).
 */
function UnrecognisedFolders({
  project,
  read,
}: {
  project: Project;
  read: ApplicationsRead | undefined;
}) {
  const { t } = useTranslation("projects");
  const id = useId();
  const folders = (read?.unrecognised ?? []).filter(
    (folder) => !project.applications.some((application) => application.slug === folder.folder),
  );
  if (folders.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        {t("applications.unrecognisedTitle")}
      </h3>
      <ul aria-labelledby={id} className="flex flex-col gap-2">
        {folders.map((folder) => (
          <li
            key={folder.folder}
            className="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-sm"
          >
            <span className="font-mono text-xs">apps/{folder.folder}</span>
            <span className="text-muted-foreground">
              {t(`applications.reason.${folder.reason}`)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
