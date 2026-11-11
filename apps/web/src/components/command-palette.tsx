import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";

import { useListProjects } from "#src/api/generated/api";
import { LoadError, Loading } from "#src/components/load-state";
import { setPreferences } from "#src/lib/preferences";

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
 * actions; and a run id pasted, opened in the environment of the page.
 */
export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const projects = useListProjects();
  const { projectId, environmentId } = useParams({ strict: false }) as {
    projectId?: string;
    environmentId?: string;
  };
  const [query, setQuery] = useState("");
  // Closed in any way, it opens empty again: Ctrl K closes it from outside, where the dialog
  // says nothing of it.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      setQuery("");
    }
  }

  const groups = useMemo<Group[]>(() => {
    const list = projects.data?.projects ?? [];
    const places: Item[] = [
      { value: "home", label: "Projets", hint: "Page", run: () => navigate({ to: "/" }) },
      {
        value: "settings",
        label: "Réglages",
        hint: "Page",
        run: () => navigate({ to: "/settings" }),
      },
    ];
    for (const project of list) {
      places.push({
        value: `project:${project.id}`,
        label: project.name,
        hint: "Projet",
        run: () => navigate({ to: "/projects/$projectId", params: { projectId: project.id } }),
      });
      for (const environment of project.environments) {
        const ids = { projectId: project.id, environmentId: environment.id };
        places.push(
          {
            value: `overview:${environment.id}`,
            label: `${project.name} / ${environment.name}`,
            hint: "Vue d'ensemble",
            run: () =>
              navigate({ to: "/projects/$projectId/environments/$environmentId", params: ids }),
          },
          {
            value: `runs:${environment.id}`,
            label: `${project.name} / ${environment.name} › Runs`,
            hint: "Runs",
            run: () =>
              navigate({
                to: "/projects/$projectId/environments/$environmentId/runs",
                params: ids,
              }),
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
        run: () =>
          navigate({
            to: "/projects/$projectId/environments/$environmentId/runs/$runId",
            params: ids,
          }),
      });
    }
    return [
      ...(found.length > 0 ? [{ value: "Run", items: found }] : []),
      { value: "Aller à", items: places },
      { value: "Actions", items: actions },
    ];
  }, [projects.data, projectId, environmentId, query, navigate]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/50 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-start justify-center px-2 pt-[12vh]">
          <Dialog.Popup
            aria-label="Palette de commandes"
            className="flex max-h-[min(34rem,80dvh)] w-full max-w-xl flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl"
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
              <div className="flex items-center gap-2 border-b px-3">
                <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <Autocomplete.Input
                  aria-label={
                    environmentId
                      ? "Chercher un projet, un environnement, une action, ou coller l'id d'un run"
                      : "Chercher un projet, un environnement ou une action"
                  }
                  placeholder={
                    environmentId
                      ? "Projet, environnement, action… ou l'id d'un run"
                      : "Projet, environnement, action…"
                  }
                  className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto py-1">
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
                            // A ring too: the background of the highlighted item is hardly
                            // lighter than the palette.
                            className="mx-1 grid cursor-default grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md px-3 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:inset-ring-1 data-highlighted:inset-ring-ring"
                          >
                            <span
                              className={
                                item.value.startsWith("run:")
                                  ? "truncate font-mono text-xs"
                                  : "truncate"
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
              <div className="flex items-center gap-3 border-t px-3 py-2 text-xs text-muted-foreground">
                <span>
                  <kbd className="rounded border bg-muted px-1 font-mono">↑</kbd>{" "}
                  <kbd className="rounded border bg-muted px-1 font-mono">↓</kbd> choisir
                </span>
                <span>
                  <kbd className="rounded border bg-muted px-1 font-mono">Entrée</kbd> ouvrir
                </span>
                <span>
                  <kbd className="rounded border bg-muted px-1 font-mono">Échap</kbd> fermer
                </span>
              </div>
            </Autocomplete.Root>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
