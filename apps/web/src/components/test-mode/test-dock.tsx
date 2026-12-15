import { useState } from "react";

import type { TestEmissionsEmissionsItem as Emission } from "#src/api/generated/api.schemas";
import { LogsTab } from "#src/components/app-logs";
import { LoadError, Loading } from "#src/components/load-state";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { PageTabs } from "#src/components/ui/page-tabs";
import { Select } from "#src/components/ui/select";
import { unverified } from "#src/lib/environment";
import { sentIds, type TestedApi, type TestedEnvironment } from "#src/lib/test-mode";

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

/**
 * The logs of the APIs of the environment tested, as Monitoring shows them (revision 9): a 500 is
 * read without leaving the test mode (test of 2026-12-13, J22). An API chosen where there are
 * several. Every line the API writes, the requests of the test mode among them: its filters by
 * request or by run narrow them.
 */
function TestLogs({ tested, apis }: { tested: TestedEnvironment; apis: TestedApi[] }) {
  const health = useEnvironmentHealth(tested);
  const [chosen, setChosen] = useState(apis[0]?.applicationId);
  const api = apis.find((candidate) => candidate.applicationId === chosen) ?? apis[0];
  if (!api) {
    return <p className="text-sm text-muted-foreground">{tested.name} ne déploie aucune API.</p>;
  }
  if (!health.data) {
    return health.isError ? (
      <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
    ) : (
      <Loading>Vérification de l'environnement…</Loading>
    );
  }
  const revision =
    health.data.applications.find((candidate) => candidate.applicationId === api.applicationId)
      ?.revision ?? null;
  return (
    <div className="flex flex-col gap-2">
      {apis.length > 1 && (
        <Select
          aria-label="API"
          value={api.applicationId}
          onChange={(event) => setChosen(event.target.value)}
          className="h-7 w-fit text-sm"
        >
          {apis.map((candidate) => (
            <option key={candidate.applicationId} value={candidate.applicationId}>
              {candidate.name}
            </option>
          ))}
        </Select>
      )}
      <LogsTab
        key={api.applicationId}
        place={tested}
        name={api.name}
        applicationId={api.applicationId}
        revision={revision}
      />
    </div>
  );
}

/** The bottom of the test mode: the emissions of the environment tested, and its logs. */
export function TestDock({
  tested,
  apis,
  emissions,
  emissionsFailure,
}: {
  tested: TestedEnvironment;
  /** The APIs of the environment tested, whose logs it shows. */
  apis: TestedApi[];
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
            // Read only while it is shown: the log of an API is read again at the pace of live.
            content: tab === "logs" && <TestLogs tested={tested} apis={apis} />,
          },
        ]}
      />
    </section>
  );
}
