# 0027. The performance and the logs of the applications

Date: 12 December 2026. Status: accepted on 12 December 2026. The owner had asked for it the same
day: "in the monitoring, we'll also have everything that is perf and logs". They wanted this
decision right after batch 4, then accepted it: "Yes, build it. As for logs, follow the industry
standards". They approved in the process the four OpenTelemetry packages it takes. Adds revision 9
of the admin API.

## Context

The Monitoring of an environment shows its applications: whether they respond, their address, their
revision. It also shows its runs: by hour, by workflow, its failures. It says nothing of what an
application costs when it runs, nor of what it writes. The only trace is a line "Later: metrics of
the applications (response time, memory)". The design says nothing of it anywhere. It also leaves
open, for the API routes (section 7, stage 11), the question of what the console shows of a route,
which has no run: its errors, its durations.

What already exists:

- **The generated APIs log in JSON** on their standard output. They use pino 10, and pino-http for
  the log of the requests. The headers, the query after `?`, the URL and the body of an HTTP error,
  and the client of pg-pool are removed or masked. The level is set by `LOG_LEVEL`.
- **Dev keeps the end of what each application writes**: 32 KB per application in the executor
  (`DEV_OUTPUT`). The console shows them in "Logs of …"; this is what says why an application did
  not start.
- **The tool reads an environment only through the admin API of its applications** (ADR 0017, 0020):
  - Local through the browser, without going through the server of the tool;
  - Dev, Staging and Production through the tool, with the key it keeps.
- **The tool hosts neither Staging nor Production**: the developer deploys them with the hosting
  provider of their choice. The tool sees neither their standard output nor their machine.
- **A project may have neither a database nor an engine** (ADR 0025). Only its admin API is certain.

## Decision

### Each API measures itself, and the admin API says it (revision 9)

This is the path of all the rest. It works the same for the four environments, Local included. It
takes neither one more service nor a database. The tool relays without keeping anything. The
measurements are made with Node alone; the logs follow OpenTelemetry (next section).

- **`GET /admin/v1/metrics`**: what the application has measured since it started, in memory.
  - **The process**, read every minute:
    - the memory (RSS, heap used);
    - the processor (in % of a core);
    - the delay of the event loop (p50, p99, through `monitorEventLoopDelay`), without the interval
      of its own measurement, which its histogram counts;
    - the start time.
  - **The HTTP requests, by route**. A route is its method and its declared path
    (`GET /orders/:id`), never the URL called: an identifier does not make one more route of it. The
    answer names them `method` and `route`, and counts the errors in `clientErrors` (4xx) and
    `serverErrors` (5xx); the semantic names of OpenTelemetry (`http.request.method`, `http.route`,
    `http.response.status_code`) remain those of the traces (corrected at the audit of 12 December
    2026, the text said that the answer followed them). For each one:
    - the number of requests;
    - the number of 4xx and 5xx responses;
    - the durations p50, p95 and p99.
  - **The intervals:**
    - per minute over the last hour, and per hour over the last 24 h;
    - the durations are counted in the thresholds OpenTelemetry advises for
      `http.server.request.duration` (5 ms to 10 s), from which the percentiles are drawn;
    - the memory stays small and does not depend on the traffic.
  - **What does not count:**
    - the routes of the admin API and `/health`, which the tool and Docker call all the time;
    - a request that finds no route, counted apart ("outside the routes"), so that a robot that
      sweeps addresses does not add a thousand rows.
- **`GET /admin/v1/logs`**: the last lines the application wrote.
  - These are the lines of pino, as they go to the standard output (next section). Pino writes to
    two streams, the output and a rolling buffer (`pino.multistream`). They therefore already have
    the headers, the query after `?` and the secrets masked.
  - **The buffer** keeps 2,000 lines or 1 MB, whichever limit is reached first. A long line is cut
    at 8 KB.
  - **Each line has an increasing number.** `after` reads what follows, so that the console can read
    live without taking everything again.
  - **The filters:** `level` (from this level up) and `q` (words). `traceId` reads the lines of a
    trace, hence of a request. `runId` reads those of a run that carry it (the engine already writes
    it on its warnings).
- **What it says of itself:** `meta` adds the start time and an instance identifier drawn at the
  start. The console can thus say "since it started 2 h ago" and see that another instance answered.

### The logs: OpenTelemetry

The industry standard for logs, traces and metrics is OpenTelemetry, from the CNCF: a data model,
naming conventions, a protocol (OTLP) that all the services on the market receive, and SDKs. The
generated APIs follow it.

- **One JSON line per event, on the standard output**, as the twelve factors want it: the hosting
  provider collects it without any setting. It is the line of pino:
  - `level` as a number, which the collectors can read;
  - `time` in ISO 8601, in UTC;
  - `msg`;
  - and, on every line written during a request or a traced job, the correlation fields the
    specification sets: `trace_id`, `span_id`, `trace_flags`.
- **Each request received opens a trace** (W3C Trace Context):
  - a caller that sends `traceparent` continues it;
  - the outgoing HTTP calls propagate it: those of the `http` module of Node through the HTTP
    instrumentation, those of its `fetch` (undici), including the `httpRequest` steps, through the
    undici instrumentation (found at the audit of 12 December 2026, added the same day on the
    owner's choice);
  - `/health` and the admin API open none: Docker and the tool call them all the time.
- **The access log** (one line per request, from pino-http) leaves out `/health` and the reads of
  the admin API, which the console does every few seconds: they would fill the buffer. The writes of
  the admin API stay in it.
- **The export goes through the Node SDK of OpenTelemetry and OTLP**, set by the standard variables:
  `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME`,
  `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_METRICS_EXPORTER`,
  `OTEL_SDK_DISABLED`.
  - **Without an endpoint set, nothing goes out.** The traces live long enough to give their
    `trace_id` to the lines, and the logs stay on the standard output.
  - **With an endpoint**, logs, traces and metrics of the HTTP instrumentation go to the collector
    or service chosen (Grafana, Datadog, Elastic, Honeycomb…), which keeps them and searches them.
    The project has nothing else to change.
- **The resource:**
  - `service.name` is the identifier of the application (`api`), unless `OTEL_SERVICE_NAME` or
    `OTEL_RESOURCE_ATTRIBUTES` gives it;
  - `service.instance.id` is the instance that `meta` gives.
- **OpenTelemetry starts before the rest of the application.** It patches `http` and pino as they
  load: `main.ts` first imports `telemetry.ts`, then the server. This works with every launcher:
  Docker, Dev, `pnpm dev`.
- **The packages**, in the generated project only, not in the tool:
  - `@opentelemetry/api` 1.10.0;
  - `@opentelemetry/sdk-node` 0.302.0;
  - `@opentelemetry/instrumentation-http` 0.302.0;
  - `@opentelemetry/instrumentation-pino` 0.72.1;
  - `@opentelemetry/instrumentation-undici` 0.36.1.

### In the console

- **The Monitoring of the environment** adds two sections, under its runs, for one API at a time
  (the first one deployed, or the one chosen):
  - **"Performance"**: its memory, its processor and the delay of its event loop, over the hour or
    the 24 h, each on its own chart; then the table of its routes, with requests, errors, p50, p95,
    p99, and a sparkline like the workflows.
  - **"Logs"**: the last 200 lines, read again at the pace of the live mode (the setting of the list
    of runs), with the level and words to filter. A line opens on its JSON; its trace filters the
    lines of its request; a `runId` leads to its run.
- **The page of an API** has the tabs "Performance" and "Logs". The box "Resources, to come"
  disappears: a site is not measured (below).
- **An API route** (stage 11 of the design) thus answers its open question: its page shows its
  requests, its errors and its durations through these measurements, and its errors in the logs.
- **Dev keeps its buffer of the executor** for an application that does not start. It cannot answer
  to its admin API: its logs then come from the executor, as today.
- **A project from before revision 9** answers 424 `outdated`, and the console says to generate it
  again, as for the statistics.

### Security

- **The logs may carry personal data**: an email in an error message, a request body that a
  developer logs. They are read with the admin key, like the data. The tool relays them without
  keeping them or logging them itself.
- **On a protected environment** (Staging, Production), the logs are read like the rest: the
  protection bears on the writes.
- **The masking stays that of the logger** (`createLoggerOptions`). What it does not remove comes
  out as is, in the console as at the hosting provider.

## What this decision does not do, and why

- **Nothing is kept beyond a restart, nor summed between instances.** A Production behind a load
  balancer with three instances answers through one of them. The console says which one and since
  when, without claiming to speak for all of them. To keep the history and sum the instances, each
  instance would have to write its counts per minute in the database of the project, in a schema of
  its own. That would be a separate decision, if a real project asks for it: it assumes a database,
  which the minimal project does not always have.
- **The logs do not go in Postgres.** Writing each line in the database of the project would load
  the database that carries the runs ("Postgres source of truth" of the engine) for a use it does
  not serve well: volume, purge, search. The hosting provider of Staging and Production already
  keeps the standard output. The console shows the recent end; the history stays at the hosting
  provider.
- **The tool hosts no collector.** OpenTelemetry exports to that of the developer. Receiving and
  keeping logs and traces (Grafana, Loki, Tempo) is a separate service, which the tool does not
  become: it only keeps the end of the logs, read through the admin API.
- **The applications send nothing to the tool.** The tool would have to be reachable from
  Production, authenticate each application and keep the data of the projects in its database. Its
  database is reserved for the tool (ADR 0020).
- **The sites (`web`) are not measured.** A site is a set of files served as they are: its
  performance is that of the hosting provider or of the browser (Web Vitals), another question.

## What the owner settled

On 12 December 2026, on the four questions of the proposal:

1. **The path**: the measurements in memory through the admin API, as proposed.
2. **The buffer of the logs**: 2,000 lines or 1 MB per application, as proposed.
3. **A link to the logs of the hosting provider**: not in this revision. The OTLP export already
   takes the logs where the developer keeps them; a link entered in the settings may come later.
4. **The place in the roadmap**: built now, before stages 9 to 12 of the design.

## Consequences

- The measurements cost each API little: a counter per request, a reading per minute and the buffer
  of the logs. Nothing is written to disk or to the database.
- A restart sets the measurements back to zero: the console says since when it counts.
- OpenTelemetry costs a trace per request and a little memory. `OTEL_SDK_DISABLED=true` turns it
  off: the lines then lose their `trace_id`, nothing else changes.
- Monitoring covers everything the tool can read of an environment without hosting it. The rest
  stays at the hosting provider.
