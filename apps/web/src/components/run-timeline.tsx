import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { type CSSProperties, useMemo, useRef, useState } from "react";

import type { AdminRun, AdminRunStepsItem } from "#src/api/generated/api.schemas";
import { STATUS_BG, StepRoleIcon, StepStatusIcon } from "#src/components/status";
import { Segmented } from "#src/components/ui/segmented";
import { usePreferences } from "#src/lib/preferences";
import { duration, milliseconds, roleOf, STEP_ROLE, STEP_STATUS } from "#src/lib/runs";
import { absolute } from "#src/lib/time";
import { cn } from "#src/lib/utils";

// The timeline of a run, which is also the table of its steps: every step on one time axis, the
// sleeps hatched until they wake, the waits dashed until they give up, and the long idle gaps
// compressed, so that a step of 40 ms stays visible next to a wait of a week.

const STEP_LIMIT_PLAIN = 200;

interface Segment {
  from: number;
  to: number;
  /** Its share of the axis. */
  weight: number;
  compressed: boolean;
}

function endOf(step: AdminRunStepsItem, now: number) {
  if (step.finishedAt) {
    return Date.parse(step.finishedAt);
  }
  if ((step.kind === "sleep" || step.kind === "wait") && step.wakeAt) {
    return Math.max(Date.parse(step.wakeAt), now);
  }
  return now;
}

/**
 * The axis: linear, or with the idle gaps of more than a few seconds folded to a sliver. Only
 * the time between the steps is folded: a step keeps its length, however long.
 */
export function axisOf(run: AdminRun, now: number, compress: boolean) {
  const start = Date.parse(run.createdAt ?? new Date(now).toISOString());
  const steps = run.steps.filter((step) => step.startedAt);
  const end = Math.max(
    run.finishedAt ? Date.parse(run.finishedAt) : now,
    ...steps.map((step) => endOf(step, now)),
    start + 1,
  );
  // What the run was busy with: its steps, not its sleeps and waits.
  const busy = steps
    .filter((step) => step.kind === "step")
    .map((step) => [Date.parse(step.startedAt!), endOf(step, now)] as const)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [from, to] of busy) {
    const last = merged.at(-1);
    if (last && from <= last[1]) {
      last[1] = Math.max(last[1], to);
    } else {
      merged.push([from, to]);
    }
  }
  const busyTotal = merged.reduce((sum, [from, to]) => sum + (to - from), 0) || end - start;
  const gapMin = Math.max(2000, busyTotal * 0.25);
  const sliver = Math.max(busyTotal * 0.08, 1);
  const segments: Segment[] = [];
  const push = (from: number, to: number, idle: boolean) => {
    if (to <= from) {
      return;
    }
    const compressed = compress && idle && to - from > gapMin;
    segments.push({ from, to, compressed, weight: compressed ? sliver : to - from });
  };
  let cursor = start;
  for (const [from, to] of merged) {
    push(cursor, Math.max(cursor, from), true);
    push(Math.max(cursor, from), to, false);
    cursor = Math.max(cursor, to);
  }
  push(cursor, end, true);
  // The share of the axis before each segment: a run of 2,000 steps has thousands of them, and
  // every row places three times on the axis.
  const before: number[] = [];
  let total = 0;
  for (const segment of segments) {
    before.push(total);
    total += segment.weight;
  }
  total ||= 1;
  const x = (time: number) => {
    // The first segment that ends at `time` or after it: they follow each other.
    let low = 0;
    let high = segments.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (segments[middle]!.to < time) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const segment = segments[low];
    if (!segment) {
      return 100;
    }
    const within =
      segment.to === segment.from ? 0 : (time - segment.from) / (segment.to - segment.from);
    return ((before[low]! + Math.max(0, within) * segment.weight) / total) * 100;
  };
  const gaps = segments.filter((segment) => segment.compressed);
  // Where each folded gap is marked, placed once for every row.
  const marks = gaps.map((gap) => ({
    from: gap.from,
    left: x(gap.from + (gap.to - gap.from) / 2),
  }));
  return { start, end, x, gaps, marks };
}

/** The columns of the table: its rows, and the layer that marks the folded gaps over them. */
const COLUMNS = "grid grid-cols-[minmax(12rem,1.2fr)_4.5rem_5.5rem_minmax(14rem,2fr)] gap-2 px-3";

type Sort = "start" | "duration" | "key";

export function RunTimeline({
  run,
  now,
  selected,
  onSelect,
}: {
  run: AdminRun;
  now: number;
  selected: string | undefined;
  onSelect: (key: string) => void;
}) {
  const [compress, setCompress] = useState(true);
  const [text, setText] = useState("");
  const [roles, setRoles] = useState<Set<string>>(new Set());
  const [statuses, setStatuses] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ by: Sort; desc: boolean }>({ by: "start", desc: false });
  const axis = useMemo(() => axisOf(run, now, compress), [run, now, compress]);

  // Exact counts: the run holds every one of its steps (2,000 at most, which a banner says). The
  // chips come in the order of the steps, whatever is chosen, so that none moves under the
  // pointer. A value chosen that no step has any more keeps its chip, at 0, to be turned off.
  const facets = useMemo(() => {
    const role = new Map<string, number>();
    const status = new Map<string, number>();
    for (const step of run.steps) {
      role.set(roleOf(step), (role.get(roleOf(step)) ?? 0) + 1);
      status.set(step.status, (status.get(step.status) ?? 0) + 1);
    }
    for (const [chosen, counts] of [
      [roles, role],
      [statuses, status],
    ] as const) {
      for (const value of chosen) {
        if (!counts.has(value)) {
          counts.set(value, 0);
        }
      }
    }
    return { role, status };
  }, [run.steps, roles, statuses]);

  const rows = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const kept = run.steps.filter(
      (step) =>
        (needle === "" || step.key.toLowerCase().includes(needle)) &&
        (roles.size === 0 || roles.has(roleOf(step))) &&
        (statuses.size === 0 || statuses.has(step.status)),
    );
    if (sort.by === "start") {
      return sort.desc ? [...kept].reverse() : kept;
    }
    const value = (step: AdminRunStepsItem) =>
      sort.by === "key" ? step.key : (milliseconds(step.startedAt, step.finishedAt, now) ?? -1);
    return [...kept].sort((a, b) => {
      const [left, right] = [value(a), value(b)];
      const order = left < right ? -1 : left > right ? 1 : 0;
      return sort.desc ? -order : order;
    });
  }, [run.steps, text, roles, statuses, sort, now]);

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = rows.length > STEP_LIMIT_PLAIN;
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual hands out functions by design; this component re-renders with the list it measures.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 32,
    overscan: 12,
    enabled: virtual,
  });

  const toggle = (set: Set<string>, value: string, update: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }
    update(next);
  };
  const header = (by: Sort, label: string) => (
    <button
      type="button"
      onClick={() =>
        setSort((current) => ({ by, desc: current.by === by ? !current.desc : by === "duration" }))
      }
      className="inline-flex items-center gap-1 hover:text-foreground"
      aria-label={`Trier par ${label}`}
    >
      {label}
      {sort.by === by &&
        (sort.desc ? (
          <ArrowDown aria-hidden className="size-3" />
        ) : (
          <ArrowUp aria-hidden className="size-3" />
        ))}
    </button>
  );
  const ariaSort = (by: Sort) =>
    sort.by === by ? (sort.desc ? "descending" : "ascending") : undefined;

  const list = virtual
    ? virtualizer
        .getVirtualItems()
        .map((item) => ({ step: rows[item.index]!, index: item.index, item }))
    : rows.map((step, index) => ({ step, index, item: null }));

  return (
    <section aria-labelledby="timeline" className="min-w-0 rounded-lg border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h2 id="timeline" className="mr-2 text-sm font-semibold">
          Chronologie
        </h2>
        <label className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Filtrer les clés"
            aria-label="Filtrer les étapes par leur clé"
            className="h-7 w-44 rounded-md border border-input bg-background pr-2 pl-7 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <div role="group" aria-label="Rôle des étapes" className="flex flex-wrap gap-1">
          {[...facets.role].map(([role, count]) => (
            <button
              key={role}
              type="button"
              aria-pressed={roles.has(role)}
              onClick={() => toggle(roles, role, setRoles)}
              className="rounded-md border px-2 py-0.5 text-xs text-muted-foreground aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-foreground"
            >
              {STEP_ROLE[role as keyof typeof STEP_ROLE]} <span className="font-mono">{count}</span>
            </button>
          ))}
        </div>
        <div role="group" aria-label="Statut des étapes" className="flex flex-wrap gap-1">
          {[...facets.status].map(([status, count]) => (
            <button
              key={status}
              type="button"
              aria-pressed={statuses.has(status)}
              onClick={() => toggle(statuses, status, setStatuses)}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs text-muted-foreground aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-foreground"
            >
              <StepStatusIcon status={status} className="size-3" />
              {STEP_STATUS[status]?.label ?? status} <span className="font-mono">{count}</span>
            </button>
          ))}
        </div>
        <Segmented
          className="ml-auto"
          label="Axe du temps"
          value={compress}
          onChange={setCompress}
          options={[
            { value: true, label: "Temps compressé" },
            { value: false, label: "Linéaire" },
          ]}
        />
      </div>

      {run.steps.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">Aucune étape pour l'instant.</p>
      ) : (
        <div
          role="table"
          aria-label="Étapes du run"
          aria-rowcount={rows.length + 1}
          className="text-xs"
        >
          <div
            role="row"
            aria-rowindex={1}
            className={cn(COLUMNS, "items-center border-b py-1.5 text-muted-foreground")}
          >
            <span role="columnheader" aria-sort={ariaSort("key")}>
              {header("key", "Étape")}
            </span>
            <span role="columnheader">Essais</span>
            <span role="columnheader" aria-sort={ariaSort("duration")}>
              {header("duration", "Durée")}
            </span>
            <span
              role="columnheader"
              aria-sort={ariaSort("start")}
              className="flex items-center justify-between font-mono"
            >
              {header("start", "Début")}
              <span>
                {duration(new Date(axis.start).toISOString(), new Date(axis.end).toISOString())}
              </span>
            </span>
          </div>
          <div ref={scroller} className={cn(virtual && "max-h-[36rem] overflow-y-auto")}>
            {/* `isolate`: the layer of the gaps rises above the rows, not above the page. */}
            <div
              className="relative isolate"
              style={virtual ? { height: virtualizer.getTotalSize() } : undefined}
            >
              {axis.marks.length > 0 && rows.length > 0 && (
                // The folded gaps, drawn once over the rows rather than in each of them.
                <div
                  aria-hidden
                  className={cn(COLUMNS, "pointer-events-none absolute inset-0 z-10")}
                >
                  <span className="relative col-start-4 h-full">
                    {axis.marks.map((mark) => (
                      <span
                        key={mark.from}
                        data-gap
                        className="absolute inset-y-0 w-px bg-border"
                        style={{ left: `${mark.left}%` }}
                      />
                    ))}
                  </span>
                </div>
              )}
              {list.map(({ step, index, item }) => (
                <StepRow
                  key={step.key}
                  step={step}
                  index={index}
                  axis={axis}
                  now={now}
                  selected={step.key === selected}
                  onSelect={() => onSelect(step.key)}
                  // Measured: a row is 2rem, which follows the size of the text.
                  measure={item ? virtualizer.measureElement : undefined}
                  style={
                    item
                      ? {
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          transform: `translateY(${item.start}px)`,
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          </div>
          {rows.length === 0 && (
            <p className="p-4 text-muted-foreground">Aucune étape avec ces filtres.</p>
          )}
        </div>
      )}
      {run.truncated && (
        <p className="border-t px-3 py-2 text-xs text-status-waiting">
          Seules les 2 000 premières étapes sont montrées.
        </p>
      )}
      <div className="flex flex-wrap gap-3 border-t px-3 py-2 text-[0.7rem] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <i className="inline-block h-2 w-4 rounded-sm bg-status-completed" /> Étape
        </span>
        <span className="inline-flex items-center gap-1">
          <i className="inline-block h-2 w-4 rounded-sm bg-[repeating-linear-gradient(135deg,var(--status-sleeping)_0_2px,transparent_2px_4px)] ring-1 ring-status-sleeping" />{" "}
          Sommeil, jusqu'au réveil
        </span>
        <span className="inline-flex items-center gap-1">
          <i className="inline-block h-2 w-4 rounded-sm border border-dashed border-status-waiting" />{" "}
          Attente, jusqu'au délai
        </span>
        {compress && axis.gaps.length > 0 && <span>≈ : temps compressé</span>}
        <span>
          Les heures de chaque essai ne sont pas gardées : une barre va du premier essai à la fin.
        </span>
      </div>
    </section>
  );
}

function StepRow({
  step,
  index,
  axis,
  now,
  selected,
  onSelect,
  measure,
  style,
}: {
  step: AdminRunStepsItem;
  /** Its place among the rows shown, which a virtual list does not all render. */
  index: number;
  axis: ReturnType<typeof axisOf>;
  now: number;
  selected: boolean;
  onSelect: () => void;
  measure?: ((element: HTMLDivElement | null) => void) | undefined;
  style?: CSSProperties;
}) {
  const { timeZone } = usePreferences();
  const started = step.startedAt ? Date.parse(step.startedAt) : null;
  const left = started === null ? 0 : axis.x(started);
  const right = started === null ? 0 : axis.x(endOf(step, now));
  const role = roleOf(step);
  const kind = step.kind;
  const until =
    !step.finishedAt && step.wakeAt && (kind === "sleep" || kind === "wait")
      ? `, ${kind === "sleep" ? "dort" : "attend"} jusqu'au ${absolute(step.wakeAt, timeZone)}`
      : "";
  const label = step.startedAt
    ? `commencée le ${absolute(step.startedAt, timeZone, { milliseconds: true })}, ${duration(step.startedAt, step.finishedAt, now)}${step.finishedAt ? "" : " jusqu'à maintenant"}${until}`
    : "pas commencée";
  return (
    <div
      ref={measure}
      data-index={index}
      role="row"
      // The header is row 1.
      aria-rowindex={index + 2}
      aria-selected={selected}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      style={style}
      className={cn(
        COLUMNS,
        "h-8 cursor-pointer items-center border-b outline-none last:border-0 hover:bg-muted/40 focus-visible:bg-muted/60 focus-visible:inset-ring-2 focus-visible:inset-ring-ring",
        selected && "bg-accent shadow-[inset_2px_0_0_var(--primary)]",
      )}
    >
      <span role="cell" className="flex min-w-0 items-center gap-1.5">
        <StepStatusIcon status={step.status} className="size-3.5" />
        <StepRoleIcon step={step} />
        <span
          className={cn("truncate font-mono", role !== "step" && "text-muted-foreground")}
          title={step.key}
        >
          {step.key}
        </span>
      </span>
      <span role="cell" className={cn("font-mono", step.attempts > 1 && "text-status-waiting")}>
        {kind === "step" ? step.attempts : "—"}
      </span>
      <span role="cell" className="font-mono text-muted-foreground">
        {duration(step.startedAt, step.finishedAt, now)}
      </span>
      <span role="cell" className="relative h-3.5" aria-label={label}>
        {started !== null && (
          <span
            aria-hidden
            className={cn(
              "absolute top-0 bottom-0 rounded-sm",
              kind === "sleep"
                ? "bg-[repeating-linear-gradient(135deg,var(--status-sleeping)_0_3px,transparent_3px_6px)] ring-1 ring-status-sleeping"
                : kind === "wait"
                  ? step.status === "completed"
                    ? "bg-status-waiting/40 ring-1 ring-status-waiting"
                    : "border border-dashed border-status-waiting"
                  : STATUS_BG[step.status],
              role === "emit" && "opacity-60",
            )}
            style={{ left: `${left}%`, width: `max(2px, ${right - left}%)` }}
          />
        )}
        {!step.finishedAt && started !== null && (
          <span
            aria-hidden
            className="absolute -top-1 -bottom-1 w-0.5 bg-foreground"
            style={{ left: `${axis.x(now)}%` }}
            title="maintenant"
          />
        )}
      </span>
    </div>
  );
}
