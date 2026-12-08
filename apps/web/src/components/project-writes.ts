import { useQueryClient } from "@tanstack/react-query";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import type { Project, Projects } from "#src/api/generated/api.schemas";
import { errorMessage } from "#src/components/form";

/** The project in the list of the projects, changed: its pages read it from there. */
export function useWriteProject() {
  const queryClient = useQueryClient();
  return (projectId: string, change: (project: Project) => Project | undefined) => {
    queryClient.setQueryData<Projects>(
      getListProjectsQueryKey(),
      (list) =>
        list && {
          projects: list.projects.flatMap((project) => {
            if (project.id !== projectId) {
              return [project];
            }
            const changed = change(project);
            return changed ? [changed] : [];
          }),
        },
    );
    void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
  };
}

export type WriteProject = ReturnType<typeof useWriteProject>;

/** Why the server refused, in the words of the settings. */
export function refusalOf(error: Error & { status?: number }) {
  const message = errorMessage(error);
  if (error.status === 409) {
    if (/application named/.test(message)) {
      return "Ce projet a déjà une application de ce nom.";
    }
    if (/has its folder/.test(message)) {
      return "Son dossier est revenu dans le dépôt : elle n'est plus à supprimer.";
    }
  }
  return message;
}
