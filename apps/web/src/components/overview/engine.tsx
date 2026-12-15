import { Gauge, Inbox, type LucideIcon, TriangleAlert, Users } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useReadEnvironmentEngine } from "#src/api/generated/api";
import type { AdminEngine } from "#src/api/generated/api.schemas";
import { StaleNotice } from "#src/components/load-state";
import { Panel, PanelQuery } from "#src/components/panel";
import { STATUS_TEXT } from "#src/components/status";
import { isOutboxLate } from "#src/lib/engine";
import { formatCount } from "#src/lib/format";
import type { EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { problemOf } from "#src/lib/runs";
import { ago, useEngineNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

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
export function Engine({ ids, revision }: { ids: EnvironmentPlace; revision: number }) {
  const { t } = useTranslation("dashboard");
  const engine = useReadEnvironmentEngine(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: revision >= 1 },
  });
  if (revision < 1 || problemOf(engine.error) === "outdated") {
    return (
      <Panel title={t("engine.title")} icon={Gauge}>
        <p className="p-4 text-sm text-muted-foreground">
          {t("engine.outdated", { revision, needed: 1 })}
        </p>
      </Panel>
    );
  }
  return (
    <Panel title={t("engine.title")} icon={Gauge}>
      <StaleNotice query={engine} className="px-4 pt-3">
        {t("engine.stale")}
      </StaleNotice>
      <PanelQuery query={engine} loading={t("engine.loading")} ghost={GHOST}>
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
  const { t } = useTranslation(["dashboard", "common"]);
  const { outbox, overdue, leases, workers, openWaits, now } = data;
  // The clock of the project, when it gives it: its dates are written by it. The page's otherwise.
  const at = useEngineNow(now);
  // Late from the same wait as on the dashboard of the environment.
  const late = isOutboxLate(outbox, at);
  return (
    <dl className="grid grid-cols-2 gap-4 p-4 text-sm @2xl:grid-cols-3 @4xl:grid-cols-6">
      <Stat
        label={t("engine.outbox")}
        icon={Inbox}
        value={outbox.pending}
        tone={late ? STATUS_TEXT.waiting : undefined}
      >
        {late && (
          <span className="flex items-center gap-1 text-xs">
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
            {t("engine.late")}
          </span>
        )}
        {outbox.oldest && <Hint>{t("engine.oldest", { ago: ago(outbox.oldest, at) })}</Hint>}
      </Stat>
      <Stat
        label={t("engine.lateWakeUps", { seconds: overdue.seconds })}
        value={overdue.runs}
        tone={overdue.runs ? STATUS_TEXT.waiting : undefined}
      >
        {overdue.oldest && <Hint>{t("engine.due", { ago: ago(overdue.oldest, at) })}</Hint>}
      </Stat>
      <Stat label={t("engine.leases")} value={leases.running}>
        {leases.expired > 0 && (
          <span className={cn("block text-xs", STATUS_TEXT.failed)}>
            {t("engine.expired", { count: leases.expired })}
          </span>
        )}
      </Stat>
      <Stat label={t("engine.openWaits")} value={openWaits} />
      <Stat label={t("engine.workers")} icon={Users} value={workers.length} className="col-span-2">
        {workers.length > 0 && (
          // Whole, one a line: a touch screen has no tooltip to read a cut id with.
          <ul className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
            {workers.map((worker) => (
              <li key={worker.worker}>
                <span className="font-mono wrap-anywhere">{worker.worker}</span>{" "}
                <span className="whitespace-nowrap">
                  · {t("common:counts.run", { count: worker.running })}
                </span>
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
