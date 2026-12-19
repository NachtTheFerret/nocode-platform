import type { StepRole } from "@repo/schemas";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RotateCcw, Search } from "lucide-react";
import { type CSSProperties, type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { AdminRun, AdminRunStepsItem } from "#src/api/generated/api.schemas";
import { statusClass, StepRoleIcon, StepStatusIcon } from "#src/components/status";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { ariaSort, SortButton } from "#src/components/ui/sort-header";
import { ToggleChip } from "#src/components/ui/toggle-chip";
import { type Change, useChanges } from "#src/lib/changes";
import { formatMs } from "#src/lib/format";
import { usePhone } from "#src/lib/media";
import { usePreference } from "#src/lib/preferences";
import { noStepsYet, roleOf, STEP_ROLE, stepEnd, stepStatus } from "#src/lib/runs";
import { absolute, duration, milliseconds } from "#src/lib/time";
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
  const end = stepEnd(step);
  if (end) {
    return Date.parse(end);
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

/**
 * The columns of the table: its rows, and the layer that marks the folded gaps over them. In a
 * narrow timeline (a phone), a row takes two lines, its bar alone on the second, across the whole
 * width; from `@2xl` (42rem), one line of four columns, which need 39rem.
 */
const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_3rem_4.75rem] gap-x-2 gap-y-1 px-3 @2xl:grid-cols-[minmax(12rem,1.2fr)_4.5rem_5.5rem_minmax(14rem,2fr)] @2xl:gap-y-0";
/** The cell of the bars, and its header: the second line of a narrow row, else the fourth column. */
const AXIS_CELL = "col-span-3 @2xl:col-span-1";

/** How the steps are sorted: by their start (by default), their duration or their key, either way. */
export interface StepSort {
  by: "start" | "duration" | "key";
  desc: boolean;
}

/** What keeps a step: words of its key, and roles and statuses (none chosen keeps them all). */
export interface StepFilters {
  text: string;
  roles: ReadonlySet<string>;
  statuses: ReadonlySet<string>;
}

/**
 * How many steps have each role and each status: exact, the run holds every one of its steps
 * (2,000 at most, which a banner says). In the order of the steps, whatever is chosen, so that no
 * chip moves under the pointer. A value chosen that no step has any more is counted 0: its chip
 * stays, to be turned off.
 */
export function stepFacets(
  steps: readonly AdminRunStepsItem[],
  chosen: Pick<StepFilters, "roles" | "statuses">,
) {
  const role = new Map<string, number>();
  const status = new Map<string, number>();
  for (const step of steps) {
    role.set(roleOf(step), (role.get(roleOf(step)) ?? 0) + 1);
    status.set(step.status, (status.get(step.status) ?? 0) + 1);
  }
  for (const [values, counts] of [
    [chosen.roles, role],
    [chosen.statuses, status],
  ] as const) {
    for (const value of values) {
      if (!counts.has(value)) {
        counts.set(value, 0);
      }
    }
  }
  return { role, status };
}

/** The steps the filters keep, in the order asked: one not started is the shortest. */
export function stepRows(
  steps: readonly AdminRunStepsItem[],
  { text, roles, statuses }: StepFilters,
  sort: StepSort,
  now: number,
) {
  const needle = text.trim().toLowerCase();
  const kept = steps.filter(
    (step) =>
      (needle === "" || step.key.toLowerCase().includes(needle)) &&
      (roles.size === 0 || roles.has(roleOf(step))) &&
      (statuses.size === 0 || statuses.has(step.status)),
  );
  if (sort.by === "start") {
    return sort.desc ? kept.toReversed() : kept;
  }
  const value = (step: AdminRunStepsItem) =>
    sort.by === "key" ? step.key : (milliseconds(step.startedAt, step.finishedAt, now) ?? -1);
  return kept.toSorted((a, b) => {
    const [left, right] = [value(a), value(b)];
    const order = left < right ? -1 : left > right ? 1 : 0;
    return sort.desc ? -order : order;
  });
}

/** A guess of the height of a row before it is measured: one line, or two on a phone. */
function rowEstimate(phone: boolean, density: "compact" | "comfort") {
  return phone ? 52 : density === "comfort" ? 42 : 32;
}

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
  const { t } = useTranslation("run");
  const [compress, setCompress] = useState(true);
  const [text, setText] = useState("");
  const [roles, setRoles] = useState<Set<string>>(new Set());
  const [statuses, setStatuses] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<StepSort>({ by: "start", desc: false });
  const axis = useMemo(() => axisOf(run, now, compress), [run, now, compress]);
  // The steps that came or moved at the last read of a run that runs: they flash, and a new bar
  // grows from its start. Nothing at the first read: a page that opens is not news.
  const changes = useChanges(
    run.steps,
    run.id,
    (step) => step.key,
    (step) => step.status,
  );
  const phone = usePhone();
  const density = usePreference((preferences) => preferences.density);

  const facets = useMemo(
    () => stepFacets(run.steps, { roles, statuses }),
    [run.steps, roles, statuses],
  );
  const rows = useMemo(
    () => stepRows(run.steps, { text, roles, statuses }, sort, now),
    [run.steps, text, roles, statuses, sort, now],
  );

  // The header row scrolls with the rows, sticky at the top of their box: one width for both, a
  // scroll bar or not. The virtual rows are placed under it.
  const scroller = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const measureHeader = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(() => setHeaderHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const virtual = rows.length > STEP_LIMIT_PLAIN;
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual hands out functions by design; this component re-renders with the list it measures.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowEstimate(phone, density),
    // To the fraction of a pixel: a row of 2.125rem is 31.875 px at the medium size, and heights
    // rounded at each row would open gaps, or overlaps, that add up down the list.
    measureElement: (element, entry) =>
      entry?.borderBoxSize[0]?.blockSize ?? element.getBoundingClientRect().height,
    scrollMargin: headerHeight,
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
  /**
   * The header of a column the steps sort by: its `aria-sort`, and its button, which sorts by it,
   * then the other way (the longest first, for a duration).
   */
  const sortHeader = (
    by: StepSort["by"],
    label: string,
    { className, children }: { className?: string; children?: ReactNode } = {},
  ) => {
    const direction = ariaSort(sort.by === by, sort.desc);
    return (
      <span role="columnheader" aria-sort={direction} className={className}>
        <SortButton
          label={label}
          direction={direction}
          onClick={() =>
            setSort((current) => ({
              by,
              desc: current.by === by ? !current.desc : by === "duration",
            }))
          }
        />
        {children}
      </span>
    );
  };

  const list = virtual
    ? virtualizer
        .getVirtualItems()
        .map((item) => ({ step: rows[item.index]!, index: item.index, item }))
    : rows.map((step, index) => ({ step, index, item: null }));
  // One stop of Tab for the steps, as for the rows of the runs, the arrows moving between them:
  // the step that had the focus last, the chosen one, or the first drawn (a long run draws a few).
  const [focused, setFocused] = useState<string>();
  const drawn = (key: string | undefined) =>
    key !== undefined && list.some(({ step }) => step.key === key);
  const stop = drawn(focused) ? focused : drawn(selected) ? selected : list[0]?.step.key;
  /** Focuses the step at `index` of the rows, drawn first when a long run has not drawn it yet. */
  const focusRow = (index: number) => {
    if (index < 0 || index >= rows.length) {
      return;
    }
    const find = () =>
      scroller.current?.querySelector<HTMLElement>(`[role="row"][data-index="${index}"]`);
    const row = find();
    if (row) {
      row.focus();
      return;
    }
    virtualizer.scrollToIndex(index);
    requestAnimationFrame(() => find()?.focus());
  };
  // As tall as the field and the axis beside them, on one line each.
  const chip = "h-7 min-h-[28px] whitespace-nowrap";

  return (
    // `isolate`: the sticky header and the layer of the gaps rise above the rows, never above the
    // header of the page.
    <section
      aria-labelledby="timeline"
      className="@container isolate min-w-0 rounded-lg border bg-card"
    >
      {/* On a phone: the title and the axis, then the filter across, then the chips. */}
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h2 id="timeline" className="mr-auto text-sm font-semibold @2xl:mr-2">
          {t("timeline.title")}
        </h2>
        <Segmented
          size="sm"
          className="@2xl:order-last @2xl:ml-auto"
          label={t("timeline.axis")}
          value={compress}
          onChange={setCompress}
          options={[
            { value: true, label: t("timeline.compressed") },
            { value: false, label: t("timeline.linear") },
          ]}
        />
        <label className="relative basis-full @2xl:basis-auto">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          {/* The field of every form: its border moves to the ring colour in a moment. */}
          <Input
            type="search"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t("timeline.filterKeys")}
            aria-label={t("timeline.filterSteps")}
            className="h-7 min-h-[28px] rounded-md pr-2 pl-7 text-xs md:text-xs @2xl:w-44 pointer-coarse:h-11"
          />
        </label>
        <div role="group" aria-label={t("timeline.roles")} className="flex flex-wrap gap-1">
          {[...facets.role].map(([role, count]) => (
            <ToggleChip
              key={role}
              className={chip}
              pressed={roles.has(role)}
              onPressedChange={() => toggle(roles, role, setRoles)}
            >
              {/* The word names the chip: the icon is only seen. */}
              <span aria-hidden className="inline-flex">
                <StepRoleIcon step={{ key: "", kind: "", role: role as StepRole }} />
              </span>
              {STEP_ROLE[role as StepRole]} <span className="font-mono">{count}</span>
            </ToggleChip>
          ))}
        </div>
        <div role="group" aria-label={t("timeline.statuses")} className="flex flex-wrap gap-1">
          {[...facets.status].map(([status, count]) => (
            <ToggleChip
              key={status}
              className={chip}
              pressed={statuses.has(status)}
              onPressedChange={() => toggle(statuses, status, setStatuses)}
            >
              <span aria-hidden className="inline-flex">
                <StepStatusIcon status={status} className="size-3" />
              </span>
              {stepStatus(status).label} <span className="font-mono">{count}</span>
            </ToggleChip>
          ))}
        </div>
      </div>

      {run.steps.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{noStepsYet()}</p>
      ) : (
        <div
          role="table"
          aria-label={t("timeline.steps")}
          aria-rowcount={rows.length + 1}
          className="text-xs"
        >
          {/* Always in a box of its own: a phone reaches the detail of a step within a screen, and
              a long run, virtual or not, scrolls in it rather than down the page. */}
          <div
            ref={scroller}
            className="max-h-[60svh] overflow-y-auto @2xl:max-h-[min(36rem,70svh)]"
            // A step the arrows bring into sight stops under the sticky header, not behind it.
            style={{ scrollPaddingTop: headerHeight }}
          >
            {/* On a touch screen, the target of 44 px of a sort button holds within it: the box of
                the rows hides for good what sticks out above its top. */}
            <div
              ref={measureHeader}
              role="row"
              aria-rowindex={1}
              className={cn(
                COLUMNS,
                "sticky top-0 z-20 items-center border-b bg-card py-1.5 text-muted-foreground pointer-coarse:py-[max(0.625rem,10px)]",
              )}
            >
              {sortHeader("key", t("timeline.step"))}
              <span role="columnheader">{t("timeline.attempts")}</span>
              {sortHeader("duration", t("peek.duration"))}
              {sortHeader("start", t("timeline.start"), {
                className: cn(AXIS_CELL, "flex items-center justify-between"),
                // The end of the axis: a sleep or a wait draws it to when it wakes. Before then it
                // is no duration of the run, which « Durée totale » gives: said as the wake, not as
                // a total longer than the run (test of 2026-12-13).
                children:
                  !run.finishedAt && axis.end > now ? (
                    <span className="font-mono" title={t("timeline.wakeHint")}>
                      {t("timeline.wakeAt", { duration: formatMs(axis.end - axis.start) })}
                    </span>
                  ) : (
                    <span className="font-mono">{formatMs(axis.end - axis.start)}</span>
                  ),
              })}
            </div>
            {/* `isolate`: the layer of the gaps rises above the rows, not above the header. */}
            <div
              className="relative isolate"
              style={virtual ? { height: virtualizer.getTotalSize() } : undefined}
            >
              {axis.marks.length > 0 && rows.length > 0 && (
                // The folded gaps, drawn once over the rows rather than in each of them; not over
                // rows of two lines, which they would cross from top to bottom.
                <div
                  aria-hidden
                  className={cn(
                    COLUMNS,
                    "pointer-events-none absolute inset-0 z-10 @max-2xl:hidden",
                  )}
                >
                  <span className="relative col-start-4 h-full">
                    {axis.marks.map((mark) => (
                      <span
                        key={mark.from}
                        data-gap
                        className="absolute inset-y-0 w-0 border-l border-dashed border-muted-foreground/40 transition-[left] duration-slow ease-move motion-reduce:transition-none"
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
                  change={changes.get(step.key)}
                  selected={step.key === selected}
                  tabbable={step.key === stop}
                  onSelect={() => onSelect(step.key)}
                  onFocus={() => setFocused(step.key)}
                  onMove={(by) => focusRow(index + by)}
                  // Measured: a row is as tall as its text, on one line or two.
                  measure={item ? virtualizer.measureElement : undefined}
                  style={
                    item
                      ? {
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          transform: `translateY(${item.start - headerHeight}px)`,
                        }
                      : undefined
                  }
                />
              ))}
            </div>
            {rows.length === 0 && (
              <p className="p-4 text-muted-foreground">{t("timeline.noMatch")}</p>
            )}
          </div>
        </div>
      )}
      {run.truncated && (
        <p className="border-t px-3 py-2 text-xs text-status-waiting">{t("timeline.truncated")}</p>
      )}
      <TimelineLegend folded={compress && axis.gaps.length > 0} />
    </section>
  );
}

/** What the bars of the timeline draw, and the mark of a folded gap while the axis folds one. */
function TimelineLegend({ folded }: { folded: boolean }) {
  const { t } = useTranslation("run");
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 border-t px-3 py-2 text-[0.7rem] text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <i className="inline-block h-2 w-4 rounded-sm bg-status-completed" /> {t("timeline.step")}
      </span>
      <span className="inline-flex items-center gap-1">
        <i className="inline-block h-2 w-4 rounded-sm bg-[repeating-linear-gradient(135deg,var(--status-sleeping)_0_2px,transparent_2px_4px)] ring-1 ring-status-sleeping" />{" "}
        {t("timeline.sleepLegend")}
      </span>
      <span className="inline-flex items-center gap-1">
        <i className="inline-block h-2 w-4 rounded-sm border border-dashed border-status-waiting" />{" "}
        {t("timeline.waitLegend")}
      </span>
      {folded && (
        <span className="inline-flex items-center gap-1">
          <i className="inline-block h-3 w-0 border-l border-dashed border-muted-foreground/70 @max-2xl:hidden" />{" "}
          {t("timeline.gap")}
        </span>
      )}
    </div>
  );
}

function StepRow({
  step,
  index,
  axis,
  now,
  change,
  selected,
  tabbable,
  onSelect,
  onFocus,
  onMove,
  measure,
  style,
}: {
  step: AdminRunStepsItem;
  /** Its place among the rows shown, which a virtual list does not all render. */
  index: number;
  axis: ReturnType<typeof axisOf>;
  now: number;
  /** Whether the last read brought it, or moved its status: it flashes once. */
  change: Change | undefined;
  selected: boolean;
  /** The one step that Tab reaches. */
  tabbable: boolean;
  onSelect: () => void;
  onFocus: () => void;
  /** To the step `by` rows away: ArrowDown and ArrowUp. */
  onMove: (by: number) => void;
  measure?: ((element: HTMLDivElement | null) => void) | undefined;
  style?: CSSProperties;
}) {
  const { t } = useTranslation("run");
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const started = step.startedAt ? Date.parse(step.startedAt) : null;
  const left = started === null ? 0 : axis.x(started);
  const right = started === null ? 0 : axis.x(endOf(step, now));
  const role = roleOf(step);
  const kind = step.kind;
  const again = step.interruptions ?? 0;
  const until =
    !step.finishedAt && step.wakeAt && (kind === "sleep" || kind === "wait")
      ? t(kind === "sleep" ? "timeline.asleepUntil" : "timeline.waitsUntil", {
          date: absolute(step.wakeAt, timeZone),
        })
      : "";
  const label = step.startedAt
    ? t(step.finishedAt ? "timeline.started" : "timeline.startedSoFar", {
        date: absolute(step.startedAt, timeZone, { milliseconds: true }),
        duration: duration(step.startedAt, stepEnd(step), now),
        until,
      })
    : t("timeline.notStarted");
  return (
    <div
      ref={measure}
      data-index={index}
      data-change={change}
      role="row"
      // The header is row 1.
      aria-rowindex={index + 2}
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      onClick={onSelect}
      onFocus={(event) => event.target === event.currentTarget && onFocus()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          onMove(event.key === "ArrowDown" ? 1 : -1);
        }
      }}
      style={style}
      className={cn(
        COLUMNS,
        // As tall as the density says, as the rows of the runs; on two lines on a phone, 44 px at
        // least. No transition on a row: a highlight that fades lags behind the pointer.
        "group/step min-h-11 cursor-pointer items-center border-b py-1.5 outline-none last:border-0 focus-visible:inset-ring-2 focus-visible:inset-ring-ring data-change:animate-flash @2xl:h-(--row) @2xl:min-h-0 @2xl:py-0",
        selected
          ? "bg-selected shadow-[inset_2px_0_0_var(--selected-border)]"
          : "hover:bg-row-hover focus-visible:bg-row-focus active:bg-row-focus",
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
      <span
        role="cell"
        className={cn(
          "flex items-center gap-1 font-mono",
          (step.attempts > 1 || again > 0) && "text-status-waiting",
        )}
        title={again > 0 ? t("timeline.doneAgain", { count: again }) : undefined}
      >
        {kind === "step" ? step.attempts : "—"}
        {again > 0 && (
          <>
            <RotateCcw aria-hidden className="size-3" />
            <span className="sr-only">{t("timeline.doneAgain", { count: again })}</span>
          </>
        )}
      </span>
      <span role="cell" className="font-mono text-muted-foreground">
        {duration(step.startedAt, stepEnd(step), now)}
      </span>
      {/* `contain: layout`: the glide of a bar lays out this cell alone, without clipping the
          marker of now, which overflows it. */}
      <span
        role="cell"
        className={cn(AXIS_CELL, "relative h-1.5 [contain:layout] @2xl:h-3.5")}
        aria-label={label}
      >
        {started !== null && (
          <span
            aria-hidden
            className={cn(
              // The axis rescales with each read of a run that runs, and changes with
              // « Linéaire »: the bars glide to their place, which shows how. A step that came
              // grows from its start, once.
              "absolute top-0 bottom-0 origin-left rounded-sm transition-[left,width] duration-slow ease-move group-data-[change=added]/step:motion-safe:animate-bar-in motion-reduce:transition-none",
              kind === "sleep"
                ? "bg-[repeating-linear-gradient(135deg,var(--status-sleeping)_0_3px,transparent_3px_6px)] ring-1 ring-status-sleeping"
                : kind === "wait"
                  ? step.status === "completed"
                    ? "bg-status-waiting/40 ring-1 ring-status-waiting"
                    : "border border-dashed border-status-waiting"
                  : statusClass(step.status).fill,
              role === "emit" && "opacity-60",
            )}
            style={{ left: `${left}%`, width: `max(2px, ${right - left}%)` }}
          />
        )}
        {!step.finishedAt && started !== null && (
          <span
            aria-hidden
            // Centred on the time it marks, set off from the bar by a ring of the card.
            className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 bg-foreground ring-2 ring-card transition-[left] duration-slow ease-move motion-reduce:transition-none"
            style={{ left: `${axis.x(now)}%` }}
            title={t("timeline.now")}
          />
        )}
      </span>
    </div>
  );
}
