import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import {
  useGetRepository,
  useListProjects,
  useReadElementIndex,
  useReadRepositoryFiles,
} from "#src/api/generated/api";
import type { ElementIndex } from "#src/api/generated/api.schemas";
import { KIND_WORDS } from "#src/components/element-heading";
import { LoadError, Loading } from "#src/components/load-state";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Kbd } from "#src/components/ui/kbd";
import { menuItem } from "#src/components/ui/menu";
import { startBranchOf } from "#src/lib/editor-branch";
import {
  homeLink,
  isId,
  overviewLink,
  placeOf,
  projectEditorLink,
  projectLink,
  runLink,
  runsLink,
  settingsLink,
  useEnvironmentSlugs,
} from "#src/lib/links";
import { setPreferences } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

interface Item {
  value: string;
  label: string;
  /** What it is, at the right: « Environnement », « Action ». */
  hint: string;
  run: () => unknown;
}

interface Group {
  value: string;
  items: Item[];
}

/** What can be done from anywhere: the look of the console. */
const ACTIONS = [
  { value: "theme-dark", run: () => setPreferences({ theme: "dark" }) },
  { value: "theme-light", run: () => setPreferences({ theme: "light" }) },
  { value: "theme-system", run: () => setPreferences({ theme: "system" }) },
  { value: "density-compact", run: () => setPreferences({ density: "compact" }) },
  { value: "density-comfort", run: () => setPreferences({ density: "comfort" }) },
] as const;

type Element = ElementIndex["elements"][number];

/** How an element is known: its slug or its name, else the name it is declared as, else its file. */
function nameOf(element: Element) {
  const own =
    element.kind === "workflow" || element.kind === "function" ? element.slug : element.name;
  const name = own ?? element.declaredAs ?? element.path.slice(element.path.lastIndexOf("/") + 1);
  return element.kind === "workflow" && element.version > 1 ? `${name} v${element.version}` : name;
}

/** The most files the palette lists for what is typed: the rest is found by typing more. */
const FILES_SHOWN = 50;

/**
 * The elements and the files of the project of the page (ADR 0020, « Une seule palette »), read on
 * the branch the editor shows, or opens on: each opens its file there. None outside a project,
 * and none until the palette opens.
 */
function useProjectElements(open: boolean, project: { id: string; slug: string } | undefined) {
  const { t } = useTranslation("shell");
  const navigate = useNavigate();
  const asked = (useSearch({ strict: false }) as { branch?: string }).branch;
  const projects = useListProjects();
  const known = projects.data?.projects.find((item) => item.id === project?.id);
  const repository = useGetRepository(project?.id ?? "", {
    query: { enabled: open && project !== undefined && asked === undefined, staleTime: 30_000 },
  });
  const workspace = repository.data?.workspace;
  const branch =
    asked ??
    (known && workspace && workspace.branches.length > 0
      ? startBranchOf(known, workspace)
      : undefined);
  const index = useReadElementIndex(
    project?.id ?? "",
    { branch: branch ?? "" },
    {
      query: { enabled: open && project !== undefined && branch !== undefined, staleTime: 30_000 },
    },
  );
  const files = useReadRepositoryFiles(
    project?.id ?? "",
    { branch: branch ?? "" },
    {
      query: { enabled: open && project !== undefined && branch !== undefined, staleTime: 30_000 },
    },
  );
  const elements = useMemo<Item[]>(
    () =>
      project && branch !== undefined
        ? (index.data?.elements ?? []).map((element) => ({
            value: `element:${element.path}:${element.at.from}`,
            label: nameOf(element),
            hint: KIND_WORDS[element.kind],
            run: () => navigate(projectEditorLink(project.slug, { branch, path: element.path })),
          }))
        : [],
    [index.data, project, branch, navigate],
  );
  // Thousands of paths: only those that hold what is typed, a few, once something is typed.
  const filesFor = (typed: string): Item[] => {
    const words = typed.toLowerCase();
    if (!project || branch === undefined || words === "") return [];
    return (files.data?.paths ?? [])
      .filter((path) => path.toLowerCase().includes(words))
      .slice(0, FILES_SHOWN)
      .map((path) => ({
        value: `file:${path}`,
        label: path,
        hint: t("palette.hints.file"),
        run: () => navigate(projectEditorLink(project.slug, { branch, path })),
      }));
  };
  return { elements, filesFor };
}

/**
 * Ctrl K: go anywhere by typing. Projects, environments and their pages, the settings, a few
 * actions; in a project, its elements; and a run id pasted, opened in the environment of the page. The whole screen of a
 * phone, where the keyboard of the screen takes half of it; a box high on the page from a tablet.
 */
export function CommandPalette({
  open,
  onOpenChange,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where the focus goes when it closes. */
  finalFocus?: () => HTMLElement | boolean;
}) {
  const { t } = useTranslation(["shell", "common"]);
  const navigate = useNavigate();
  const projects = useListProjects();
  const here = useEnvironmentSlugs();
  const slug = (useParams({ strict: false }) as { project?: string }).project;
  const current = projects.data?.projects.find(
    (project) => project.slug === slug || project.id === slug,
  );
  const { elements, filesFor } = useProjectElements(open, current);
  // Short enough for a phone of 320 px: the label of the field says it whole, elements included.
  const placeholder = here ? t("palette.placeholderWithRun") : t("palette.placeholder");
  const [query, setQuery] = useState("");
  // Closed in any way, it opens empty again: Ctrl K closes it from outside, where the dialog
  // says nothing of it. Emptied as it opens, not as it closes: its list stays still while it
  // fades out.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
    }
  }

  // The places change with the projects, not with what is typed.
  const places = useMemo<Item[]>(() => {
    const list = projects.data?.projects ?? [];
    const places: Item[] = [
      {
        value: "home",
        label: t("common:nav.projects"),
        hint: t("palette.hints.page"),
        run: () => navigate(homeLink()),
      },
      {
        value: "settings",
        label: t("common:nav.settings"),
        hint: t("palette.hints.page"),
        run: () => navigate(settingsLink()),
      },
    ];
    for (const project of list) {
      places.push({
        value: `project:${project.id}`,
        label: project.name,
        hint: t("palette.hints.project"),
        run: () => navigate(projectLink(project.slug)),
      });
      for (const environment of project.environments) {
        const ids = placeOf(project, environment);
        places.push(
          {
            value: `overview:${environment.id}`,
            label: `${project.name} / ${environment.name}`,
            hint: t("palette.hints.overview"),
            run: () => navigate(overviewLink(ids)),
          },
          {
            value: `runs:${environment.id}`,
            label: t("palette.runsOf", { project: project.name, environment: environment.name }),
            hint: t("common:nav.runs"),
            run: () => navigate(runsLink(ids)),
          },
        );
      }
    }
    return places;
  }, [projects.data, navigate, t]);

  // A run id typed, or pasted: its label is what was typed, so that the filter keeps it.
  const typed = query.trim();
  const runId = isId(typed) ? typed : undefined;
  const files = filesFor(typed);
  const groups = useMemo<Group[]>(() => {
    const found: Item | undefined =
      runId === undefined
        ? undefined
        : here
          ? {
              value: `run:${runId}`,
              label: runId,
              hint: t("palette.hints.openRun"),
              run: () => navigate(runLink({ ...here, runId: runId.toLowerCase() })),
            }
          : {
              value: `run-elsewhere:${runId}`,
              label: runId,
              hint: t("palette.hints.noEnvironment"),
              run: () => undefined,
            };
    const actions = ACTIONS.map(({ value, run }) => ({
      value,
      label: t(`palette.actions.${value}`),
      hint: t("palette.hints.action"),
      run,
    }));
    return [
      ...(found ? [{ value: t("palette.groups.run"), items: [found] }] : []),
      ...(elements.length > 0 ? [{ value: t("palette.groups.elements"), items: elements }] : []),
      ...(files.length > 0 ? [{ value: t("palette.groups.files"), items: files }] : []),
      { value: t("palette.groups.places"), items: places },
      { value: t("palette.groups.actions"), items: actions },
    ];
  }, [places, elements, files, runId, here, navigate, t]);

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      label={t("palette.label")}
      placement="top"
      finalFocus={finalFocus}
      viewportClassName="px-4 max-md:items-stretch max-md:p-0"
      // Filling the screen of a phone, it fades in place: a scale would zoom the whole screen.
      className="flex max-h-[min(40rem,85dvh)] max-w-xl flex-col overflow-hidden max-md:h-dvh max-md:max-h-none max-md:max-w-none max-md:rounded-none max-md:border-0 max-md:pt-(--safe-top) max-md:pb-(--safe-bottom) max-md:[--motion-scale:1]"
    >
      <Autocomplete.Root
        open
        inline
        items={groups}
        autoHighlight="always"
        keepHighlight
        value={query}
        onValueChange={setQuery}
      >
        <div className="flex shrink-0 items-center gap-2 border-b px-3">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {/* The placeholder, short enough for the field of a phone of 320 px (the label says it
              whole), is drawn over the field: a field that has the focus, as this one always
              does, cuts its own at a letter, never with an ellipsis. Not in forced colours, which
              would draw it as typed text, over the field's own that they bring back. */}
          <span className="relative flex min-w-0 flex-1">
            <Autocomplete.Input
              aria-label={
                here
                  ? t("palette.searchWithRun")
                  : current
                    ? t("palette.searchInProject")
                    : t("palette.search")
              }
              placeholder={placeholder}
              className="peer h-11 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-transparent forced-colors:placeholder:text-[GrayText]"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 hidden truncate text-sm leading-11 text-muted-foreground peer-placeholder-shown:block forced-colors:hidden! pointer-coarse:text-[length:max(1rem,16px)]"
            >
              {placeholder}
            </span>
          </span>
          {/* A touch screen has no Escape. */}
          <Dialog.Close render={<Button variant="ghost" size="sm" className="-mr-1 md:hidden" />}>
            {t("common:actions.close")}
          </Dialog.Close>
        </div>
        {/* Its height holds while the projects load and while few things match: the box does not
            jump under the pointer. Its own scroll never runs on into the page. */}
        <div className="min-h-[min(14rem,40dvh)] flex-1 scroll-py-2 overflow-y-auto overscroll-contain py-1">
          {/* Without the projects, what is listed is not all there is. */}
          {!projects.data && (
            <div className="px-3 py-2 text-sm">
              {projects.isPending ? (
                <Loading>{t("common:loading.projects")}</Loading>
              ) : (
                <LoadError onRetry={projects.refetch}>{t("common:failed.projects")}</LoadError>
              )}
            </div>
          )}
          <Autocomplete.Empty>
            {projects.data && (
              <p className="px-4 py-6 text-sm text-muted-foreground">{t("palette.empty")}</p>
            )}
          </Autocomplete.Empty>
          <Autocomplete.List>
            {(group: Group) => (
              <Autocomplete.Group key={group.value} items={group.items} className="py-1">
                <Autocomplete.GroupLabel className="px-3 py-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
                  {group.value}
                </Autocomplete.GroupLabel>
                <Autocomplete.Collection>
                  {(item: Item) => (
                    <Autocomplete.Item
                      key={item.value}
                      value={item}
                      onClick={() => {
                        onOpenChange(false);
                        void item.run();
                      }}
                      className={cn(
                        menuItem,
                        "mx-1 grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-3 text-sm",
                      )}
                    >
                      <span
                        className={
                          item.value.startsWith("run:") ? "truncate font-mono text-xs" : "truncate"
                        }
                      >
                        {item.label}
                      </span>
                      <span className="text-xs text-muted-foreground">{item.hint}</span>
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
        </div>
        {/* Keys a touch screen has not. */}
        <div className="flex shrink-0 items-center gap-3 border-t px-3 py-2 text-xs text-muted-foreground pointer-coarse:hidden">
          <span>
            <Trans
              t={t}
              i18nKey="palette.keys.choose"
              components={{ kbd: <Kbd />, kbd2: <Kbd /> }}
            />
          </span>
          <span>
            <Trans t={t} i18nKey="palette.keys.open" components={{ kbd: <Kbd /> }} />
          </span>
          <span>
            <Trans t={t} i18nKey="palette.keys.close" components={{ kbd: <Kbd /> }} />
          </span>
        </div>
      </Autocomplete.Root>
    </DialogShell>
  );
}
