# 0018. Filtering runs: revision 3, the query bar and the views

Date: 12 November 2026. Status: accepted.

## Context

Batch 2 of the console (design, phase 3, stage 2): finding runs among thousands. Until now, the
admin API only filtered by one workflow and one status, from the most recent to the oldest. The
owner chose:

- a query bar in text and facets bound to it, which write the same query;
- views saved in the tool, per project, shared as long as there are no accounts.

The decisions of the design hold: Postgres stays the source of truth, and the `wf` tables do not
change.

## Decision

### Revision 3 of the admin API

`GET /admin/v1/runs` takes, besides `after` and `limit`:

| Parameter                    | What it keeps                                                          |
| ---------------------------- | ---------------------------------------------------------------------- |
| `workflow`                   | one slug, or several separated by commas                               |
| `status`                     | one status, or several separated by commas                             |
| `version`                    | one version                                                            |
| `from`, `to`                 | started from this instant on, before this instant                      |
| `minDuration`, `maxDuration` | in milliseconds, from the start to the end, or to now if still running |
| `error`                      | words of its error (its name, its message), whatever their case        |
| `step`                       | it has a step with this key                                            |
| `input`                      | words of its input, whatever their case                                |
| `sort`, `order`              | `createdAt` or `duration`, `desc` or `asc`                             |

The cursor is still the id of the last run of the page. The next page starts from what sorts that
run, then from its id.

`GET /admin/v1/runs/facets` counts the runs of a filter by status, by workflow and by version. Each
dimension is counted without its own condition: a facet says what choosing it would give.

`meta` announces revision 3 with `runs.filters` and `runs.facets`.

Without a new index, the words and the duration are read on the rows (ILIKE on the text of the JSON,
`extract` on the dates). These are scans of the runs the other conditions keep, under the 4 s limit
of the read-only pool. A period bounds them: the console puts one by default on text searches.

### The tool

The tool checks each value, then relays it as is. A project that does not serve `runs.filters` would
answer as if nothing had been asked. When asked for what only revision 3 reads, the tool therefore
answers `outdated` ("generate the project again"): several workflows or statuses, a condition after
them, a sort. A single workflow and a single status still go through, as before.

### The console

The query is written in words, as here in French:

`statut:échoué,en-cours workflow:ship-order version:2 depuis:24h durée:>5s étape:label erreur:"timeout" tri:long dupont`

- The keys and the statuses are in French. Their English names are accepted too.
- Words without a key search the input.
- `depuis` (since) and `avant` (before) take a duration (`30m`, `24h`, `7j`) or a date.
- `durée` (duration) takes `>5s`, `<1m` or `2s..10s`.
- `tri` (sort) takes `récent`, `ancien`, `long` or `court` (recent, old, long, short).

_Since 15 December 2026, the console writes the query in the language it shows, English by default._

The facets above the table write the same query. The bar and the facets always say the same thing.

The address keeps one parameter per condition (`workflow`, `status`, `since`…): earlier links stay
valid. A relative period stays relative, the tool resolves it when reading.

### The saved views

A `saved_views` table of the tool keeps, per project, a name and the conditions of a list of runs.
They hold in each environment of the project. As long as there are no accounts, everyone who opens
the tool shares them; with accounts, they will become personal or shared.

## Consequences

- A project generated before revision 3 keeps its list. The console shows it the conditions it
  reads, and says to generate it again for the others.
- Sorting by duration and searching words without a period scan every run. On a large database they
  may exceed the 4 s: the console says so and suggests bounding the period.
