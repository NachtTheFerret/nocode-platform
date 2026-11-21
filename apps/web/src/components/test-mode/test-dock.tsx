import { useState } from "react";

import { Time } from "#src/components/time";
import { PageTabs } from "#src/components/ui/page-tabs";
import { type AdminEmission, type LocalPlace, sentIds } from "#src/lib/local/test-mode";

/** Where an emission comes from, as the test mode says it. */
function directionOf(emission: AdminEmission, sent: Set<string>) {
  if (sent.has(emission.id)) {
    return "envoyé par vous";
  }
  return emission.sourceRunId === null ? "reçu" : "émis";
}

/** The emissions of Local, oldest first, as its runs and its routes made them. */
function EventsPanel({
  place,
  emissions,
  failure,
}: {
  place: LocalPlace;
  emissions: AdminEmission[] | undefined;
  failure: string | undefined;
}) {
  const sent = sentIds(place.environmentId);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="text-muted-foreground">
        Les émissions de votre projet local. Elles restent dans Local : aucune ne part vers Dev,
        Staging ou Production.
      </p>
      {failure !== undefined && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
      {emissions === undefined ? null : emissions.length === 0 ? (
        <p className="text-muted-foreground">Aucune émission pour l'instant.</p>
      ) : (
        <table className="w-full table-fixed text-left">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="w-24 py-1 font-medium">
                Heure
              </th>
              <th scope="col" className="w-32 py-1 font-medium">
                Sens
              </th>
              <th scope="col" className="w-44 py-1 font-medium">
                Événement
              </th>
              <th scope="col" className="py-1 font-medium">
                Contenu
              </th>
            </tr>
          </thead>
          <tbody>
            {emissions.toReversed().map((emission) => (
              <tr key={emission.id} className="border-t align-top">
                <td className="py-1 text-xs text-muted-foreground">
                  <Time value={emission.createdAt} />
                </td>
                <td className="py-1">{directionOf(emission, sent)}</td>
                <td className="truncate py-1 font-mono text-xs">{emission.event}</td>
                <td
                  className="truncate py-1 font-mono text-xs"
                  title={JSON.stringify(emission.payload)}
                >
                  {JSON.stringify(emission.payload)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

type DockTab = "events" | "logs";

/** The bottom of the test mode: the emissions of Local, and its logs (later). */
export function TestDock({
  place,
  emissions,
  emissionsFailure,
}: {
  place: LocalPlace;
  emissions: AdminEmission[] | undefined;
  emissionsFailure: string | undefined;
}) {
  const [tab, setTab] = useState<DockTab>("events");
  return (
    <section aria-label="Outils du mode test" className="min-h-0 overflow-auto border-t p-3">
      <PageTabs
        label="Outils du mode test"
        value={tab}
        onChange={setTab}
        tabs={[
          {
            value: "events",
            label: "Événements",
            count: emissions?.length,
            content: <EventsPanel place={place} emissions={emissions} failure={emissionsFailure} />,
          },
          {
            value: "logs",
            label: "Journaux",
            content: (
              <p className="text-sm text-muted-foreground">
                Plus tard : les journaux de chaque application de Local, en direct.
              </p>
            ),
          },
        ]}
      />
    </section>
  );
}
