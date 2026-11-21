import type { Application } from "#src/api/generated/api.schemas";

/** Items filed under one key, or under none (`key` null). */
export interface Filed<Item> {
  key: string | null;
  items: Item[];
}

/**
 * Items filed by a key: those under none first, then each key by its name; in each, the order
 * they came in. The groups of the applications of a project, the modules of the workflows and of
 * the routes of an API.
 */
export function filedBy<Item>(items: Item[], keyOf: (item: Item) => string | null): Filed<Item>[] {
  const filed = Map.groupBy(items, keyOf);
  return [...filed.entries()]
    .toSorted(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
    .map(([key, under]) => ({ key, items: under }));
}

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
  return filedBy(applications, (application) => application.group ?? null).map(
    ({ key, items }) => ({ group: key, applications: items }),
  );
}
