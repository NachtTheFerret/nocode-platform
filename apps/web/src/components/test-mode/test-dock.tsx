import { useState } from "react";

import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { PageTabs } from "#src/components/ui/page-tabs";
import {
  type AdminEmission,
  type LocalApi,
  type LocalPlace,
  resetDatabase,
  sentIds,
  TestModeError,
} from "#src/lib/local/test-mode";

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

/** The database of Local, and « Réinitialiser la base ». */
function DatabasePanel({
  place,
  api,
  onReset,
}: {
  place: LocalPlace;
  api: LocalApi | undefined;
  onReset: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string }>();
  const reset = async () => {
    if (!api) return;
    setResetting(true);
    try {
      await resetDatabase(place, api);
      setOutcome({ ok: true, text: "La base de Local ne contient plus que le jeu d'essai." });
      onReset();
    } catch (error) {
      setOutcome({
        ok: false,
        text: error instanceof TestModeError ? error.message : "La réinitialisation a échoué.",
      });
    } finally {
      setResetting(false);
      setAsking(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        La base de Local, sur votre machine : celle que <code className="font-mono">pnpm dev</code>{" "}
        utilise.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={!api || resetting} onClick={() => setAsking(true)}>
          Réinitialiser la base (jeu d'essai)
        </Button>
        <span className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground">
          Générer des données de test · Plus tard
        </span>
      </div>
      {outcome && (
        <p role="status" className={outcome.ok ? "text-muted-foreground" : "text-destructive"}>
          {outcome.text}
        </p>
      )}
      <DialogShell
        open={asking}
        onOpenChange={setAsking}
        alert
        label="Réinitialiser la base de Local"
        className="max-w-[27.5rem] p-5"
      >
        <div className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Réinitialiser la base de Local ?</h2>
          <p className="text-sm">
            Les tables du projet, ses runs et ses émissions sont vidés, puis le jeu d'essai de{" "}
            <code className="font-mono">packages/db/src/seed.ts</code> est écrit. Les workflows et
            les événements que déclare le code restent. Cela ne se défait pas.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Annuler
            </Button>
            <Button variant="destructive" disabled={resetting} onClick={() => void reset()}>
              Réinitialiser
            </Button>
          </div>
        </div>
      </DialogShell>
    </div>
  );
}

type DockTab = "events" | "database" | "logs";

/** The bottom of the test mode: the emissions of Local, its database, its logs (later). */
export function TestDock({
  place,
  api,
  emissions,
  emissionsFailure,
  onReset,
}: {
  place: LocalPlace;
  /** The API that answers for the whole project: its apps share the database. */
  api: LocalApi | undefined;
  emissions: AdminEmission[] | undefined;
  emissionsFailure: string | undefined;
  onReset: () => void;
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
            value: "database",
            label: "Base de Local",
            content: <DatabasePanel place={place} api={api} onReset={onReset} />,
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
