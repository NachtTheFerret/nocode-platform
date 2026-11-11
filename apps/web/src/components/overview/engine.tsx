import { Gauge, Inbox, type LucideIcon, TriangleAlert, Users } from "lucide-react";
import type { ReactNode } from "react";

import { useReadEnvironmentEngine } from "#src/api/generated/api";
import type { AdminEngine } from "#src/api/generated/api.schemas";
import { StaleNotice } from "#src/components/load-state";
import { Panel, PanelQuery } from "#src/components/panel";
import { STATUS_TEXT } from "#src/components/status";
import { countOf, formatCount } from "#src/lib/format";
import type { EnvironmentIds } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { problemOf } from "#src/lib/runs";
import { ago, useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** An outbox whose oldest emission waited this long is late: the dispatcher is not keeping up. */
const LATE_MS = 10_000;

/** An engine as it usually reads, every hint there: the height of the panel while it loads. */
const GHOST: AdminEngine = {
  now: null,
  outbox: { pending: 0, oldest: "2026-01-01T00:00:00.000Z" },
  overdue: { seconds: 5, runs: 0, oldest: "2026-01-01T00:00:00.000Z" },
  leases: { running: 0, expired: 0 },
  // As long as the id the engine gives a worker by default: `worker-${randomUUID()}`.
  workers: [{ worker: "worker-00000000-0000-0000-0000-000000000000", running: 0 }],
  openWaits: 0,
};

/** How the engine is doing: its outbox, its late wake-ups, its leases, its workers. */
export function Engine({ ids, revision }: { ids: EnvironmentIds; revision: number }) {
  const engine = useReadEnvironmentEngine(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: revision >= 1 },
  });
  if (revision < 1 || problemOf(engine.error) === "outdated") {
    return (
      <Panel title="Moteur" icon={Gauge}>
        <p className="p-4 text-sm text-muted-foreground">
          Le projet ne donne pas l'état de son moteur : il sert la révision {revision} de l'API
          d'administration. Régénérez-le pour la révision 1.
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Moteur" icon={Gauge}>
      <StaleNotice query={engine} className="px-4 pt-3">
        Le moteur n'a pas pu être relu : il est montré tel qu'il était.
      </StaleNotice>
      <PanelQuery query={engine} loading="Lecture du moteur…" ghost={GHOST}>
        {(data) => <EngineStats data={data} />}
      </PanelQuery>
    </Panel>
  );
}

/**
 * Two stats a row on a phone, three on a tablet, all five on a row from 56rem, the workers on two
 * tracks: their ids are long. Each stat spans two rows of the grid (`subgrid`), its label and its
 * value: the values of a row start level, whatever the lines their labels take.
 */
function EngineStats({ data }: { data: AdminEngine }) {
  const clock = useNow();
  const { outbox, overdue, leases, workers, openWaits, now } = data;
  // The clock of the project, when it gives it: its dates are written by it.
  const at = now ? Date.parse(now) : clock;
  const late =
    outbox.pending > 0 && outbox.oldest !== null && at - Date.parse(outbox.oldest) > LATE_MS;
  return (
    <dl className="grid grid-cols-2 gap-4 p-4 text-sm @2xl:grid-cols-3 @4xl:grid-cols-6">
      <Stat
        label="Émissions à distribuer"
        icon={Inbox}
        value={outbox.pending}
        tone={late ? STATUS_TEXT.waiting : undefined}
      >
        {late && (
          <span className="flex items-center gap-1 text-xs">
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
            en retard
          </span>
        )}
        {outbox.oldest && <Hint>la plus vieille {ago(outbox.oldest, at)}</Hint>}
      </Stat>
      <Stat
        label={`Réveils en retard (plus de ${overdue.seconds}\u00a0s)`}
        value={overdue.runs}
        tone={overdue.runs ? STATUS_TEXT.waiting : undefined}
      >
        {overdue.oldest && <Hint>dû {ago(overdue.oldest, at)}</Hint>}
      </Stat>
      <Stat label="Baux en cours" value={leases.running}>
        {leases.expired > 0 && (
          <span className={cn("block text-xs", STATUS_TEXT.failed)}>
            {countOf(leases.expired, "expiré")}
          </span>
        )}
      </Stat>
      <Stat label="Attentes ouvertes" value={openWaits} />
      <Stat
        label="Workers qui tiennent un run"
        icon={Users}
        value={workers.length}
        className="col-span-2"
      >
        {workers.length > 0 && (
          // Whole, one a line: a touch screen has no tooltip to read a cut id with.
          <ul className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
            {workers.map((worker) => (
              <li key={worker.worker}>
                <span className="font-mono wrap-anywhere">{worker.worker}</span>{" "}
                <span className="whitespace-nowrap">· {countOf(worker.running, "run")}</span>
              </li>
            ))}
          </ul>
        )}
      </Stat>
    </dl>
  );
}

/** A line under a value, in the text font: the value alone is a number. */
function Hint({ children }: { children: ReactNode }) {
  return <span className="block text-xs text-muted-foreground">{children}</span>;
}

function Stat({
  label,
  icon: Icon,
  value,
  tone,
  className,
  children,
}: {
  label: string;
  icon?: LucideIcon;
  value: number;
  tone?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn("row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1", className)}>
      <dt className="flex items-start gap-1 text-xs text-muted-foreground">
        {Icon && <Icon aria-hidden className="mt-px size-3.5 shrink-0" />}
        {label}
      </dt>
      <dd className={cn("min-w-0", tone)}>
        <span className="font-mono font-medium tabular-nums">{formatCount(value)}</span>
        {children}
      </dd>
    </div>
  );
}
