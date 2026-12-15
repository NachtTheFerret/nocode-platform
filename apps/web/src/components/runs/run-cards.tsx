import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { AdminRunsRunsItem } from "#src/api/generated/api.schemas";
import { type RowMenuHandle, RowMenuTrigger } from "#src/components/runs/run-row-menu";
import { RunStatusIcon, statusClass } from "#src/components/status";
import { Elapsed, Time } from "#src/components/time";
import type { Change } from "#src/lib/changes";
import { runElement } from "#src/lib/focus";
import { shortId } from "#src/lib/format";
import { type EnvironmentPlace, runLink } from "#src/lib/links";
import { keepFocus } from "#src/lib/row-focus";
import { runStatus } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/**
 * The chosen card in sight once, as the list first shows it at its top (a link to it, « Dans la
 * liste »): not when it is in sight already, nor when the page came back to where it was.
 */
function useRevealed(selected: string | undefined) {
  const revealed = useRef(false);
  useEffect(() => {
    if (revealed.current || selected === undefined) {
      return;
    }
    revealed.current = true;
    const card = runElement(selected);
    const box = card?.getBoundingClientRect();
    if (card && box && scrollY === 0 && (box.top < 0 || box.bottom > innerHeight)) {
      card.scrollIntoView({ block: "center" });
    }
  }, [selected]);
}

/**
 * The runs of a page on a phone: a card each, which opens the page of its run, its menu beside it.
 * What a table would cut or hide in a sideways scroll, a card says at full size: the status, the
 * workflow and its version, when it started and for how long, when it wakes, its id. The chosen run
 * (`?run=`, j and k with a keyboard) is marked; no pane opens beside it.
 */
export function RunCards({
  runs,
  selected,
  changes,
  stale,
  menu,
  ids,
}: {
  runs: AdminRunsRunsItem[];
  selected: string | undefined;
  changes: ReadonlyMap<string, Change>;
  stale: boolean;
  menu: RowMenuHandle;
  ids: EnvironmentPlace;
}) {
  const { t } = useTranslation(["runs", "common"]);
  useRevealed(selected);
  return (
    <ul
      aria-label={t("common:nav.runs")}
      aria-busy={stale}
      data-runs-list=""
      className={cn(
        "divide-y overflow-hidden rounded-xl border text-sm transition-opacity duration-base ease-move",
        stale && "opacity-60 delay-wait",
      )}
    >
      {runs.map((run) => {
        const asleep = (run.status === "sleeping" || run.status === "waiting") && run.wakeAt;
        return (
          <li key={run.id} ref={keepFocus} className="relative">
            <Link
              {...runLink({ ...ids, runId: run.id })}
              data-run={run.id}
              data-change={changes.get(run.id)}
              aria-current={run.id === selected ? "true" : undefined}
              className={cn(
                // As tall as two rows of the density, 44 px at least on a touch screen; its two
                // lines in the middle of that height, level with the menu beside them.
                "flex min-h-[calc(var(--row)+1.25rem)] flex-col justify-center bg-background py-2 pr-14 pl-3 outline-none",
                "hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring active:bg-row-focus",
                "aria-[current=true]:bg-selected aria-[current=true]:shadow-[inset_2px_0_0_var(--selected-border)]",
                "data-change:animate-flash",
              )}
            >
              <span className="flex items-center gap-2">
                <RunStatusIcon status={run.status} />
                <span
                  title={run.workflow}
                  className="min-w-0 truncate font-mono text-[0.8rem] font-medium"
                >
                  {run.workflow}
                </span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  v{run.version}
                </span>
                {/* Short of room (a long slug, a large text), the date gives way before the
                    workflow: it is whole in its tooltip. */}
                <span className="ml-auto min-w-0 shrink-[4] truncate pl-1 text-xs text-muted-foreground">
                  <Time value={run.createdAt} />
                </span>
              </span>
              <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pl-6 text-xs text-muted-foreground">
                <span className={statusClass(run.status).text}>{runStatus(run.status).label}</span>
                <span className="font-mono">
                  <Elapsed from={run.createdAt} to={run.finishedAt} />
                </span>
                {asleep && (
                  <span>
                    <Trans
                      t={t}
                      i18nKey="wakesUp"
                      components={{ date: <Time value={run.wakeAt} mayBeAhead /> }}
                    />
                  </span>
                )}
                <code className="font-mono">{shortId(run.id)}</code>
              </span>
            </Link>
            {/* Beside the link, not in it: a button cannot be inside a link. */}
            <RowMenuTrigger
              menu={menu}
              run={run}
              size="icon-sm"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-100"
            />
          </li>
        );
      })}
    </ul>
  );
}
