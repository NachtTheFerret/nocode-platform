import { useState } from "react";

import type { TestEmissionsEmissionsItem as Emission } from "#src/api/generated/api.schemas";
import { Time } from "#src/components/time";
import { PageTabs } from "#src/components/ui/page-tabs";
import { sentIds, type TestedEnvironment } from "#src/lib/test-mode";

/** Where an emission comes from, as the test mode says it. */
function directionOf(emission: Emission, sent: Set<string>) {
  if (sent.has(emission.id)) {
    return "envoyé par vous";
  }
  return emission.sourceRunId === null ? "reçu" : "émis";
}

/** Why the emissions could not be read: in a sentence, then what the project or the tool said. */
export interface EmissionsFailure {
  summary: string;
  reason: string;
}

/** The emissions of the environment tested, oldest first, as its runs and its routes made them. */
function EventsPanel({
  tested,
  emissions,
  failure,
}: {
  tested: TestedEnvironment;
  emissions: Emission[] | undefined;
  failure: EmissionsFailure | undefined;
}) {
  const sent = sentIds(tested.environmentId);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="text-muted-foreground">
        Les émissions de {tested.local ? "votre projet local" : tested.name}. Elles restent dans{" "}
        {tested.name}
        {tested.others.length > 0 && ` : aucune ne part vers ${listOf(tested.others)}`}.
      </p>
      {failure !== undefined && (
        <p role="alert" className="text-destructive">
          <span>{failure.summary}</span>
          {failure.reason !== "" && <span> {failure.reason}</span>}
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

/** « Dev, Staging ou Production ». */
function listOf(names: string[]) {
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} ou ${names.at(-1)!}`;
}

/** The bottom of the test mode: the emissions of the environment tested, and its logs (later). */
export function TestDock({
  tested,
  emissions,
  emissionsFailure,
}: {
  tested: TestedEnvironment;
  emissions: Emission[] | undefined;
  emissionsFailure: EmissionsFailure | undefined;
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
            content: (
              <EventsPanel tested={tested} emissions={emissions} failure={emissionsFailure} />
            ),
          },
          {
            value: "logs",
            label: "Journaux",
            content: (
              <p className="text-sm text-muted-foreground">
                Plus tard : les journaux de chaque application de {tested.name}, en direct.
              </p>
            ),
          },
        ]}
      />
    </section>
  );
}
