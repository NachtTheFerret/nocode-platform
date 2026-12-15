# 0026. The statistics of the runs, through the admin API

Date: 9 December 2026. Status: accepted (batch 4 of the feedback on the big test). Adds revision 8
of the admin API; it is what the design called "revision 4" (section 7, stage 2, batch 3), a number
taken since by `meta.branch`.

## Context

The console already counts the runs of an environment: `workflows` gives, per workflow, the
unfinished runs and those of the last 24 hours, and the facets (revision 3) count what a filter
keeps. None of these reads says how the runs spread over time, how long they last, which step is
slow or which errors come back. The dashboard ("Charts"), Monitoring and remarks P5, P6 and P13 of
the big test ask for it.

Reading all the runs of a period to count them in the browser does not hold: 100 runs per page at
most, and a project starts thousands of them a day. The count is therefore done in the project, by
Postgres, and the tool only relays the result.

## Decision

### Revision 8: `stats`

Four reads, in `GET`, on the read-only pool (4 s):

- `GET /admin/v1/stats/runs`: the runs started in each interval, by workflow and by outcome
  (completed, failed, cancelled, unfinished: queued, running, sleeping, waiting for an event,
  paused).
- `GET /admin/v1/stats/durations`: the duration of the finished runs, by interval of their start, in
  p50, p95 and p99, total and active, and the same over the whole period.
- `GET /admin/v1/stats/steps`: the slowest steps of the code in the period, by their p95.
- `GET /admin/v1/stats/errors`: the runs that failed in the period, grouped by workflow, by the step
  that failed and by their error, the largest groups first, each with its count per interval.

### The period

- **`from` is required, `to` is now** by the clock of Postgres, like the rest of the API: the clocks
  of the browser and of the server of the tool do not count.
- **The interval is 5 minutes, an hour or a day** (`bucket`, an hour by default). The intervals
  start from `from`: the console that wants them on its hours or its days gives a `from` that is
  one, in the time zone of the user. A day is 24 hours: when the clocks change, the intervals shift
  by an hour over the day, which a chart does not show.
- **750 intervals at most**: 30 days fit by hour, two and a half days by 5 minutes. Beyond that, and
  for an end before the start, the project answers 400 with what is wrong.
- **`workflow`** restricts to one or several workflows (slugs, separated by commas), like the
  filters of revision 3.

### What counts

- **A run counts when it starts** (`created_at`) for the starts and the durations, and **when it
  fails** (`finished_at`) for the errors: a run started the day before that fails today is an error
  of today.
- **The active duration removes the pauses**: the time of each sleep and of each wait, from its
  start to its end, or to the end of the run if it did not finish (an abandoned wait). It does not
  go below zero: the clock of Postgres may go back a little in Docker.
- **Only completed or failed runs have a duration**: a cancelled run says when someone stopped it,
  not how long the work takes. An interval without a finished run has no percentile (`null`), never
  a zero. The percentiles are interpolated (`percentile_cont`).
- **A step counts as one whatever its turn**: `log#2` is `log`. The sleeps, the waits, the
  compensations (`undo:`) and the emissions are not steps here: they are not steps of the code. Only
  the finished steps, completed or failed, of the runs started in the period count.
- **An error is filed by its workflow, its step, its name and the first 300 characters of its
  message.** Its step is the last failed step of the run, compensations aside; none when the run
  failed outside a step. The answer also gives the number of failed runs and of groups, of which it
  only shows the first (10 by default, 50 at most, like the steps).

### In the tool

The tool relays each read like those of revision 3: its query checked before it is sent (a period
without a start, an unknown interval, more than 50 rows: 400 without asking anything), then as is; a
project from before revision 8 answers 424 `outdated`, and a 400 of the project is relayed with its
words. The browser does the same for Local (ADR 0020).

### Outside this decision

- **The charts** of the console: the dashboard, Monitoring and remarks P5, P6 and P13 come next, on
  these reads.
- **"Hide from statistics"** of a workflow (ADR 0022): a setting of the tool, kept per project,
  which changes nothing in the API.
- **A table of counts kept in advance**: the reads count on demand, on the indexes of the runs
  (`created_at`; `workflow_id, created_at`; `workflow_id, finished_at` of the failures). If a long
  period exceeds the 4 s of the pool on a real project, a table of counts per hour will come with
  its own decision.

## Consequences

- A project generated before this revision keeps answering: the console says so ("The project does
  not count its runs over time", with the revision to generate again) and does not show its charts.
- The statistics follow the database of the project: a purged run no longer counts.
- The durations and the intervals rely on the clock of Postgres; a project whose clock goes back may
  show a null active duration, never a negative one.
