# 0028. The actions on runs

Date: 12 December 2026. Status: accepted on 12 December 2026. The owner chose the actions on runs as
the follow-up to Monitoring ("Actions on runs"). They then settled the two points the design left
open:

- a step in progress when a pause or a cancellation comes: "It finishes, then stops";
- the safeguards of Staging and Production: "Confirmation by name".

Adds revision 10 of the admin API.

## Context

The design (section 7, phase 3, stage 3; batch 4 of the console) provides for these actions:

- cancel a run;
- pause it, then resume it;
- retry a failed run from the step that failed;
- relaunch it with the same input;
- enable and disable a workflow.

It already sets three rules for them:

- cancelling undoes nothing;
- a pause takes the status `paused`, without a migration;
- a running run stops at its next step, since each write of a worker checks its lease and the status
  `running`.

This last rule has a cost. The write of a step that has already acted (an email sent, an order
placed with a carrier) would be refused. The step would start again on resuming, and the email would
go out twice.

What already exists in the engine:

- **The test mode pauses a run** at a breakpoint (ADR 0019, revision 5): the run goes to `paused`
  before the step, which `resume` then lets through.
- **A run is replayed** at each wake-up. The steps done are read again, not done again. A sleep
  resumes until its time. A wait first looks for the emission it waits for among those that have
  come since the start of the run.
- **`wf.workflows.enabled`** exists. A disabled workflow no longer takes a run from an emission, and
  `engine.trigger` refuses it. Nothing changes it yet.
- **The test mode relaunches a run with the same input** (`POST /admin/v1/test/runs`), in
  development only.

## Decision

### A step in progress finishes, then the run stops

Pausing or cancelling a run that is executing gives it its status at once, `paused` or `cancelled`.
The worker keeps its lease until the end of the step in progress, whose result is recorded as usual.
Before the next one (a step, a sleep, a wait), it sees the status, gives the lease back and stops.
There is neither a new status nor a migration. The guard of the worker still checks its lease, and
now accepts `paused` and `cancelled` in addition to `running`.

- **The console shows it.** As long as a paused or cancelled run keeps a lease that is still valid,
  it writes "Its step in progress finishes first" (`leaseOwner` and `leaseUntil` of the run, which
  it already reads).
- **Resuming before the end of the step** puts the run back to `running`, and nothing stops.
  Starting it again at that moment, with a second worker, would have the step done twice.
- **A run that ends in the meantime ends.** If the step in progress was its last, it goes to
  `completed` or `failed`, whatever was asked.
- **If the worker dies**, the run stays paused or cancelled. On resuming, the interrupted step
  starts again, as after a crash.
- **An emission outside a step**, between the step in progress and the next one, still goes out: it
  is not a step.

### Cancelling

- A run that waits for its turn, sleeps, waits for an emission or is paused goes to `cancelled`,
  with its end date.
- A run that is executing stops as above.
- Nothing is undone. The compensations (`undo`, `rollbackOnFailure`) do not run, even if the
  cancellation arrives during a rollback.

### Pausing and resuming

- A run that waits for its turn, sleeps or waits for an emission goes to `paused`, without a wake-up
  time.
- Resuming it makes it due at once, and it is replayed:
  - a sleep resumes until its time;
  - a wait finds the emission that came during the pause, if it arrived before its time limit, and
    keeps waiting otherwise;
  - a wait whose time limit passed during the pause ends as timed out.
- A run stopped at a breakpoint of the test mode is resumed as the test mode would: it goes past
  that breakpoint.

### Retrying a failed run

- Only a `failed` run whose API still has the code of its version. Otherwise it is a refusal, which
  says to relaunch it.
- The failed step is erased and starts again with all its attempts. The run goes back to `pending`,
  without an error or an end date. Its successful steps are read again, not done again.
- **Refused if it has already handled its failure**: a compensation has run, or each failed step had
  around it a `catch` or a `finally` that did a step. Their effects have taken place: doing the step
  again after a compensation would leave the data half undone. The refusal says to relaunch it with
  the same input.
- **A step that a `catch` handled earlier** in the run stays as it is: doing it again would change
  the path it took. Only the failed step that nothing handled starts again.

### Relaunching with the same input

- A new run of the workflow, at its current version, with the input of the original run. The latter
  does not change.
- Refused if the workflow is disabled, or if the application no longer starts it in the background.
- An input that the current version refuses gives a 400, with what its schema says.

### Disabling and enabling a workflow

- A disabled workflow starts no more runs:
  - neither on an emission;
  - nor through `engine.trigger`, which already refuses it.
- The emissions that came while it was disabled start nothing, even once the workflow is enabled
  again. There is no catch-up.
- The runs already started go on. They are paused or cancelled one by one.
- **A route workflow cannot be disabled**: it only runs in the request, and does not read `enabled`.
  Disabling it is refused (409); it is its route that is removed.

### The safeguards

- **In the console**, on Staging and Production (the protected environments): every action opens a
  dialog, which asks to type the name of the environment before confirming.
- **On Local and Dev**: cancelling and disabling ask for a simple confirmation. Pausing, resuming,
  retrying and enabling are done in one click. Relaunching also asks for a simple confirmation since
  the revision of 14 December 2026.
- **The admin API** serves them everywhere, behind its key. There is no variable to close them, as
  `ADMIN_DATA_WRITES` closes the writing of the data.

### Revision 10 of the admin API

Revision 10 is called `actions` in `features`. Its routes:

- `POST /admin/v1/runs/{id}/cancel`, `…/pause`, `…/resume` and `…/retry` answer with the state of
  the run after the action: `{ id, status, stopping }`. `stopping` is true as long as its step in
  progress is finishing.
- `POST /admin/v1/runs/{id}/relaunch` answers `201 { id }`, the id of the new run.
- `PUT /admin/v1/workflows/{slug}/enabled`, with `{ enabled }`, answers `{ slug, enabled }`.

The answers to the special cases:

- **An action already done** (cancelling a cancelled run, pausing a paused run) changes nothing and
  answers 200.
- **An action that does not apply** gives a 409 that says why. For example: pausing a finished run,
  resuming a run that is not paused, retrying a run that has not failed.
- **A run of a workflow that another application executes** gives a 404, as in the test mode.

### Who receives the action

- **The API whose code has the workflow of the run**, as for the test mode. Its workers take the run
  and its queue wakes it. The console chooses it from the workflows each application describes.
- **Dev, Staging and Production**: the tool relays the action to that API. Each write goes out only
  once.
- **Local**: the browser sends it itself, like its other writes.

## Consequences

- The rule of the design "each write of a worker checks its lease and the status `running`" becomes:
  it checks its lease, and the status only stops it before the next step.
- While it finishes its step, a run may be `paused` or `cancelled` while keeping a lease. The
  catch-up task only takes up the expired leases of the `running` runs. A paused or cancelled run
  whose worker is dead therefore needs nobody.
- `ExecutionOutcome` gains `stopped`: the run stopped on request, and its lease is given back.
- The projects generated before revision 10 do not have these routes. The console does not show the
  actions there, and says to generate the project again.

## Revision of 14 December 2026: a relaunch keeps its original run

The gardening test of 13 December (J38) showed two defects of "Relaunch with the same input". The
new run said "Triggered by: a call", and the original run did not say that it had been relaunched.
The relaunch also went out in one click, while it does all the effects of the run again: an email, a
payment. The owner accepted the proposed fix ("Yes, go on").

- **The engine keeps the original run** in `wf.runs.relaunch_of`, with `on delete set null`. A
  relaunch of a relaunch points to the run it starts from, not to the first of the line.
- **Revision 17 of the admin API** (`runs.relaunch`) gives in `runs/:id` the original run
  (`relaunchOf`) and the relaunches (`relaunches`): identifier, status and creation, the oldest
  first, 100 at most.
- **The console** says "relaunch of" and the original run under "Triggered by", and lists the
  relaunches of a run under "Relaunches", each one a link.
- **Relaunching asks for a simple confirmation on Local and Dev.** The console does not know
  beforehand whether a run had effects, so it asks at each relaunch. The test mode still relaunches
  in one click: its runs are tries.
