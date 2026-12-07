import { Link } from "@tanstack/react-router";

import type { FluxEvent, FluxRow } from "#src/components/flux/graph";
import { textLink } from "#src/components/ui/text-link";
import { type EnvironmentPlace, workflowLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

/** The three relations of an event to the workflows, in the order a chain reads them. */
const RELATIONS = [
  { key: "emitters", title: "Émis par", none: "Aucun workflow ne l'émet" },
  { key: "listeners", title: "Lance", none: "Ne lance aucun workflow" },
  { key: "waiters", title: "Attendu par", none: "Aucun workflow ne l'attend" },
] as const;

/**
 * The events of an environment: a table from 48rem of the page, a row per event; a card per event
 * below, where four columns would not hold.
 */
export function EventsList({
  events,
  place,
  apps,
}: {
  events: FluxEvent[];
  place: EnvironmentPlace;
  /** More than one API: each workflow says which one runs it. */
  apps: boolean;
}) {
  return (
    <>
      <div className="hidden min-w-0 overflow-x-auto rounded-xl border @3xl/page:block">
        <table aria-label="Événements" className="w-full text-sm">
          <thead className="text-left text-xs whitespace-nowrap text-muted-foreground">
            <tr className="border-b">
              <th scope="col" className="px-4 py-2 font-medium">
                Événement
              </th>
              {RELATIONS.map((relation) => (
                <th key={relation.key} scope="col" className="px-3 py-2 font-medium">
                  {relation.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.name} className="border-b align-top last:border-0 hover:bg-row-hover">
                <th scope="row" className="min-w-44 px-4 py-2 text-left font-normal">
                  <span className="font-mono text-[0.8rem]">{event.name}</span>
                  {event.label && (
                    <div className="text-xs text-muted-foreground">{event.label}</div>
                  )}
                </th>
                {RELATIONS.map((relation) => (
                  <td key={relation.key} className="px-3 py-2">
                    <Workflows
                      rows={event[relation.key]}
                      none={relation.none}
                      place={place}
                      apps={apps}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul aria-label="Événements" className="flex flex-col gap-3 @3xl/page:hidden">
        {events.map((event) => (
          <li
            key={event.name}
            aria-label={event.name}
            className="flex flex-col gap-2 rounded-xl border bg-card p-3"
          >
            <div>
              <p className="font-mono text-sm font-semibold">{event.name}</p>
              {event.label && <p className="text-xs text-muted-foreground">{event.label}</p>}
            </div>
            <dl className="flex flex-col gap-2">
              {RELATIONS.map((relation) => (
                <div key={relation.key} className="flex flex-col gap-0.5">
                  <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {relation.title}
                  </dt>
                  <dd>
                    <Workflows
                      rows={event[relation.key]}
                      none={relation.none}
                      place={place}
                      apps={apps}
                    />
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The workflows of a relation, each a link to its page; a dash when there is none. */
function Workflows({
  rows,
  none,
  place,
  apps,
}: {
  rows: FluxRow[];
  none: string;
  place: EnvironmentPlace;
  apps: boolean;
}) {
  if (rows.length === 0) {
    // A dash to the eye; what it means to a screen reader.
    return (
      <span className="text-muted-foreground">
        <span aria-hidden>—</span>
        <span className="sr-only">{none}</span>
      </span>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {rows.map((row) => (
        <li key={row.key} className="flex flex-wrap items-baseline gap-x-1.5">
          <Link
            {...workflowLink(place, row.slug)}
            className={cn("hit-area font-mono text-[0.8rem]", textLink)}
          >
            {row.slug}
          </Link>
          {apps && <span className="text-xs text-muted-foreground">{row.application.name}</span>}
        </li>
      ))}
    </ul>
  );
}
