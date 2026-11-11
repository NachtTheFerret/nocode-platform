import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";

import { useListProjects } from "#src/api/generated/api";
import { LoadError, Loading } from "#src/components/load-state";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Kbd } from "#src/components/ui/kbd";
import { menuItem } from "#src/components/ui/menu";
import {
  homeLink,
  overviewLink,
  projectLink,
  runLink,
  runsLink,
  settingsLink,
  useEnvironmentParams,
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ctrl K: go anywhere by typing. Projects, environments and their pages, the settings, a few
 * actions; and a run id pasted, opened in the environment of the page. The whole screen of a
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
  const navigate = useNavigate();
  const projects = useListProjects();
  const { projectId, environmentId } = useEnvironmentParams() ?? {};
  const placeholder = environmentId ? "Projet, action, id de run…" : "Projet, action…";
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

  const groups = useMemo<Group[]>(() => {
    const list = projects.data?.projects ?? [];
    const places: Item[] = [
      { value: "home", label: "Projets", hint: "Page", run: () => navigate(homeLink()) },
      {
        value: "settings",
        label: "Réglages",
        hint: "Page",
        run: () => navigate(settingsLink()),
      },
    ];
    for (const project of list) {
      places.push({
        value: `project:${project.id}`,
        label: project.name,
        hint: "Projet",
        run: () => navigate(projectLink(project.id)),
      });
      for (const environment of project.environments) {
        const ids = { projectId: project.id, environmentId: environment.id };
        places.push(
          {
            value: `overview:${environment.id}`,
            label: `${project.name} / ${environment.name}`,
            hint: "Vue d'ensemble",
            run: () => navigate(overviewLink(ids)),
          },
          {
            value: `runs:${environment.id}`,
            label: `${project.name} / ${environment.name} › Runs`,
            hint: "Runs",
            run: () => navigate(runsLink(ids)),
          },
        );
      }
    }
    const actions: Item[] = [
      {
        value: "theme-dark",
        label: "Thème sombre",
        hint: "Action",
        run: () => setPreferences({ theme: "dark" }),
      },
      {
        value: "theme-light",
        label: "Thème clair",
        hint: "Action",
        run: () => setPreferences({ theme: "light" }),
      },
      {
        value: "theme-system",
        label: "Thème du système",
        hint: "Action",
        run: () => setPreferences({ theme: "system" }),
      },
      {
        value: "density-compact",
        label: "Densité compacte",
        hint: "Action",
        run: () => setPreferences({ density: "compact" }),
      },
      {
        value: "density-comfort",
        label: "Densité confortable",
        hint: "Action",
        run: () => setPreferences({ density: "comfort" }),
      },
    ];
    const found: Item[] = [];
    const id = query.trim();
    if (UUID.test(id) && !(projectId && environmentId)) {
      found.push({
        value: `run-elsewhere:${id}`,
        label: id,
        hint: "Ouvrez d'abord un environnement",
        run: () => undefined,
      });
    }
    if (UUID.test(id) && projectId && environmentId) {
      const ids = { projectId, environmentId, runId: id.toLowerCase() };
      found.push({
        // Its label is what was typed, so that the filter keeps it.
        value: `run:${id}`,
        label: id,
        hint: "Ouvrir ce run ici",
        run: () => navigate(runLink(ids)),
      });
    }
    return [
      ...(found.length > 0 ? [{ value: "Run", items: found }] : []),
      { value: "Aller à", items: places },
      { value: "Actions", items: actions },
    ];
  }, [projects.data, projectId, environmentId, query, navigate]);

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      label="Palette de commandes"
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
                environmentId
                  ? "Chercher un projet, un environnement, une action, ou coller l'id d'un run"
                  : "Chercher un projet, un environnement ou une action"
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
            Fermer
          </Dialog.Close>
        </div>
        {/* Its height holds while the projects load and while few things match: the box does not
            jump under the pointer. Its own scroll never runs on into the page. */}
        <div className="min-h-[min(14rem,40dvh)] flex-1 scroll-py-2 overflow-y-auto overscroll-contain py-1">
          {/* Without the projects, what is listed is not all there is. */}
          {!projects.data && (
            <div className="px-3 py-2 text-sm">
              {projects.isPending ? (
                <Loading>Chargement des projets…</Loading>
              ) : (
                <LoadError onRetry={projects.refetch}>
                  Les projets n'ont pas pu se charger.
                </LoadError>
              )}
            </div>
          )}
          <Autocomplete.Empty>
            {projects.data && (
              <p className="px-4 py-6 text-sm text-muted-foreground">Rien ne correspond.</p>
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
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> choisir
          </span>
          <span>
            <Kbd>Entrée</Kbd> ouvrir
          </span>
          <span>
            <Kbd>Échap</Kbd> fermer
          </span>
        </div>
      </Autocomplete.Root>
    </DialogShell>
  );
}
