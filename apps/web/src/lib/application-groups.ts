import type { Application } from "#src/api/generated/api.schemas";

/** Applications filed together: a group of the project, or those on their own (`group` null). */
export interface ApplicationGroup<Item extends Pick<Application, "group">> {
  group: string | null;
  applications: Item[];
}

/**
 * The applications of a project by their group: those on their own first, then each group by its
 * name; in each, the order they were declared in.
 */
export function byGroup<Item extends Pick<Application, "group">>(
  applications: Item[],
): ApplicationGroup<Item>[] {
  const groups = Map.groupBy(applications, (application) => application.group ?? null);
  return [...groups.entries()]
    .toSorted(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
    .map(([group, items]) => ({ group, applications: items }));
}
