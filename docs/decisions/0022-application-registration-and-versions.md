# 0022. The registration of applications and the versions of workflows

Date: 22 November 2026. Status: accepted. Completes the section "Versioning of the workflows" of the
design and ADR 0019, and changes a point of ADR 0017: a single key per environment.

## Context

On the mock-up, the owner found the system of versions "still too vague": they want certainties, and
the interface says too little of it. They also proposed a separate admin API, generated with the
project, so as no longer to impose an API at creation and to administer everything in one place.

What exists today:

- the number `version` of the `@Workflow` decorator, written by hand (1 by default);
- each run keeps the version that created it;
- as it starts, each application writes the versions of its workflows, and the version of its code
  becomes the current one: new runs take it;
- a worker that does not have the code of a version leaves the run to another.

What was decided without being built: the comparison of two versions of the code, the old code kept
beside it, the warning at deployment, the status "blocked: version missing" and the removal of old
versions. Hence two real dangers:

- **a forgotten version**: the unfinished runs replay the new code and go wrong;
- **an old file deleted**: its runs wait forever, with one log line as the only trace.

The audit added a third point: during a progressive deployment, an older instance that starts brings
the current version back down.

## Decision

### The applications register in the database

- **A `wf.instances` table** in the database of the generated projects, one row per running process:
  - `id` (uuid, the identifier of the instance);
  - `app` (the identifier of the application, its folder `apps/<id>`);
  - `commit` (the one the process runs, or null if unknown);
  - `started_at`, then `seen_at`, its heartbeat, every 10 s, in Postgres time;
  - `description` (jsonb): what `GET /admin/v1/app` says today (workflows, routes, emissions, waits,
    events, versions).

  Any instance deletes the rows that have not been seen for 24 h.

- **An application is running** if one of its instances was seen less than 30 s ago (three
  heartbeats). The clock of Postgres under Docker, which goes back by about a second, does not
  matter at this scale.
- **Any API of an environment answers for the whole project**: its applications, their commit, their
  health and their workflows, read in this table (a revision 6 of the admin API).
  `GET /admin/v1/app` stays, for older projects.
- **A single key per environment.** All the APIs of an environment share the same `ADMIN_API_KEY`,
  as `pnpm bootstrap` already does locally. The tool keeps one sealed key per environment, and tries
  the addresses of its APIs one after the other. Each application keeps its address: for the links,
  to "Try" a route, and for the health of a web application, which does not write to the database
  and is still queried over HTTP.
- **The commit** comes from an `APP_COMMIT` variable set at deployment: by the executor for Dev, by
  the build of the hosting provider for Staging and Production. Local reads it with git as it
  starts. Without it, the console says "unknown commit".
- **The test mode stays in each application**, in development: its breakpoints are in its memory.

### Administration stays in each API

- **`/admin/v1` stays a module of each API** (`apps/api/src/admin` of the base). Its code is in the
  repository, readable and extensible; its routes are listed in the API page of the console, marked
  "system".
- **A separate admin application (`apps/admin`) is set aside.** It would cost one more process to
  host in each environment, each application would keep its identity and its test mode anyway, and a
  project without an API has no runs to administer. What it would bring is obtained through the
  registration: one address and one key per environment, a readable administration. If it is needed
  one day, the module moves to an application of its own without being rewritten.
- **No "system" workflows for the administration.** It must answer when the engine is unwell, and
  going through it would add runs and noise. So as not to distort the statistics, the console has a
  display filter, "Hide from statistics", per workflow, kept in the tool per project like the saved
  views.

### The versions

The rule, said as is in the interface: **"A run keeps the code it started with until the end."**

1. **The tool sets the number, never the user.** At each commit made in the tool, it compares the
   model of the steps of each durable workflow with that of the previous commit, with the rules of
   the design (section 3). On a breaking change, it raises the `version` of the decorator and keeps
   the old code beside it, in `<slug>.v<N>.workflow.ts`, its class renamed
   (`FulfillOrderWorkflowV3`) and declared in the same module, in the same commit. The commit dialog
   says so, with the reason ("step label removed"). A compatible change changes nothing.
2. **Code written outside the tool** goes through the checks after each commit and through
   `nocode check`: a breaking change without a new version is an error, "breaking change without a
   new version", with "Create version N" in the editor, which writes the kept file.
3. **Before a deployment**, `nocode check --env <environment>` and the console say how many
   unfinished runs remain on each old version.
4. **Removing an old version is suggested, never automatic.** When no unfinished run uses it any
   more, in all the environments the tool reads, the Problems panel notes it
   ("fulfill-order.v3.workflow.ts can be removed") with "Remove", which puts the deletion in the
   Changes. An environment that does not respond suspends the suggestion. The status of the version
   (`workflow_versions.status`) goes from `draining` to `retired` when its code is no longer
   deployed anywhere.
5. **A missing version blocks its runs, and it shows.** An unfinished run whose version is in the
   code of no running instance (read in `wf.instances`) takes the status `blocked` ("Blocked ·
   version missing"). `runs.status` is a text: no migration. It starts again by itself when the code
   comes back. The console offers two ways out: restore the file from the commit where it still was,
   or cancel the run (batch 4).
6. **The current version never goes down by itself.** As it starts, an application only raises it,
   up to the version of its code. The exception is still the HTTP version of a workflow that was
   durable (design, section 5). After a rollback, the new runs are created on a missing version and
   are blocked, which shows; the console offers "Go back to vN", an action that writes the current
   version (batch 4).
7. **The versions show everywhere:**
   - in the header of a workflow, "v4 · abc1234": the commit that created the version, which the
     executor finds in git, serves as a unique identifier;
   - a Versions tab: for each one, why it exists, its commit and its date, its unfinished runs by
     environment, and its state (current, draining, retired);
   - on the page of a run of an old version: "v3 · old version: this run keeps the code it started
     with";
   - the Version column and facet of the list of runs;
   - the line of the commit dialog, and a help page, "How versions work".

## Consequences

- **The `wf.instances` table is added to the database of the generated projects**, with revision 6
  of the admin API. An existing project receives it through its next migration (`db:generate`).
- **In the tool, the key moves from the deployments to the environments.** This is a migration that
  moves data, written by hand like that of ADR 0017: it will be submitted to the owner when it is
  written.
- **The `version` of the decorator is written by the tool.** A developer can still write it by hand:
  the check verifies it.
- **Comparing the versions needs the model of the steps**: it comes with the index of the elements
  (ADR 0020, next stage).
- **The commit of Staging and Production depends on the hosting provider**, which must set
  `APP_COMMIT` at build time; the Dockerfile of the generated applications takes a build argument
  for it.
- **The separate admin API stays an open door**, not a plan.

## Implementation

This part follows what is built; it does not change the decision.

- **14 December 2026: the current version no longer goes down.** As it starts, an instance keeps the
  higher of the two: its own and that of the database.
- **14 December 2026: the commit.**
  - It is given by `meta.commit` in revision 11 of the admin API. Revision 6, which this ADR
    provided for, was taken in the meantime by the tables.
  - `APP_COMMIT` is set by the executor for Dev, and the Dockerfile takes it as a build argument.
  - Local reads the commit in the files of git.
  - Monitoring shows it beside the revision.
- **14 December 2026: `wf.instances`.**
  - Revision 12: `GET /admin/v1/instances` gives the processes of all the applications. For each
    one, it says its commit, its description and whether it is still running (seen less than 30 s
    ago).
  - The heartbeat begins as soon as the application starts, every 10 s. An instance that stops
    deletes its row. A row not seen for 24 h is deleted.
  - Monitoring says how many instances of each API are running.
  - The single key per environment comes next.
- **14 December 2026: the status "blocked".**
  - Revision 13. A worker that does not have the code of a due run blocks it if no running process
    of `wf.instances` keeps its version. With no registered process at all, the run stays due:
    nothing says that the version is missing.
  - Each heartbeat of a process puts back in the queue the blocked runs of the versions its code
    keeps. They therefore start again at most 10 s after the code comes back.
  - The console writes it "Blocked · version missing" and offers "Cancel". Restoring the file from a
    commit will come with the version set at commit.
- **14 December 2026: the state of the versions.**
  - Revision 14. At each heartbeat, the state of each version follows the running processes: the
    current one `active`, an older one `draining` while a running process keeps its code, `retired`
    otherwise. If its code comes back, it becomes `draining` again.
  - The admin API also gives the unfinished runs of each version. The Versions tab shows both.
  - "Remove", which puts the deletion of the kept file in the Changes, will come with the version
    set at commit, which creates that file.
- **14 December 2026: the version set at commit.**
  - The comparison follows the rules of the design (section 3). It does not yet see a value read
    after a transaction that did not return it.
  - When committing in the tool, the dialog announces that a workflow moves to version N and why. It
    writes the old code in `<slug>.v<N>.workflow.ts`, its class renamed and declared in the module,
    raises the `version` of the new one, then commits the whole.
  - A workflow written with `defineWorkflow` is refused: its class cannot be renamed.
  - To come: the error "breaking change without a new version" for code written outside the tool,
    "Remove", and the restoration from a commit.
- **14 December 2026: the error for code written outside the tool.**
  - The index of a branch compares each workflow with the commit where its version began: the
    oldest, going up the first parents, where the file has the same `version`.
  - A breaking change there is the error "breaking change without a new version", in the Problems
    panel, with the reason and the version to create.
  - The history read is bounded: the last 500 commits that touch a workflow, and 50 per file. Beyond
    that, the comparison starts from the oldest one read.
  - "Create version N", in the Problems panel of the editor's home page, reads the file at the most
    recent commit of the version that is still compatible with its beginning (the problem carries
    that commit, `since`): a run started after a step added at the end does that step too. It writes
    as drafts the kept file, the workflow at the next version and the module; they are committed
    from Changes.
- **14 December 2026: "Remove".**
  - The home page of the editor reads, for each kept version of the branch, the unfinished runs of
    that version in each environment of the project (revision 14, `versions.unfinished`).
  - When none has any, the Problems panel says "… can be removed", with "Remove": the deletion of
    the file, with what declares it in the module, goes into a draft after confirmation, like
    "Delete" in the explorer.
  - An environment without an API is not read and does not count. An environment that does not
    respond, or of an older revision, suspends the suggestion, and the panel says which one.
- **14 December 2026: restoring the code of a version from a commit.**
  - The page of a blocked run offers "Restore the code of vN". The executor looks for the version in
    the branch the environment follows, or else in the most recent commit of its history that
    declares it (the last 2,000 commits; a deleted file is read in the parent of the commit that
    deleted it).
  - Found in a commit, it is written as drafts, like "Create version N": the kept file
    `<slug>.v<N>.workflow.ts`, its class renamed (unless it was already the kept file, removed
    since), and the module that declares it again. The run starts again once that code is committed
    and deployed.
  - Already in the branch: the page says so, and that it remains to be deployed. No commit has it:
    the page offers to cancel the run. On a protected branch, nothing is written: the page says so.
- **14 December 2026: "v4 · abc1234".**
  - The executor reads, in the history of a workflow's file on a branch, when each version began:
    the oldest commit, going up the first parents, where the file has that `version`, with its date.
    It also says why: the breaking changes since the last code of the version before. The history
    read is that of the index: 50 commits per file.
  - The page of a durable workflow says "v4 · abc1234" under its name, on the branch the environment
    deploys (its default branch if it names none). The Versions tab gains "Why" and "Commit", with
    its date.
  - Without a repository in the tool, or if the branch does not have this workflow, the page keeps
    the number alone.
- **14 December 2026: the old version of a run, and the help.**
  - The page of a run of a version older than the current one says "v3 · old version: this run keeps
    the code it started with", with the current version ("kept" once finished).
  - A help page, "How versions work" (`/help/versions`), is the first of the console. The Versions
    tab, the commit dialog (in a new tab) and this line lead to it.
- **14 December 2026: a single key per environment.**
  - `environments` gains `admin_key`, `key_set_at` and `key_urls`. The key is sealed for the
    environment and the addresses of its APIs: it only goes to them. Adding an API or changing an
    address asks for the key again; removing an API seals it again for those that remain.
  - The migration moves no data: SQL cannot seal again, the secret is only in the API. At the first
    use of an environment, the API keeps the most recent of the keys of its APIs that still open
    (the owner's choice, 14 December 2026), for the addresses whose own key opens. A separate
    migration (`20261214174251_outgoing_arachne`, the owner's approval of 14 December 2026) then
    removed the columns of the deployments, and this takeover with them: the key of an environment
    not taken over yet must be given again.
  - Dev makes one key for all its APIs. The form of an environment has a single key field, above the
    addresses of its APIs; the contract no longer takes a key beside an address.
- **15 December 2026: the catch-up itself blocks the runs of a missing version.**
  - A run was blocked only if a wake-up brought it to a worker. But no wake-up goes out for a
    version that nobody has: it stayed "sleeping" or "waiting for an event" forever (test of 15
    December, K26).
  - Each pass of the catch-up now blocks the runs due for 30 s whose version no running process
    keeps. These 30 s let an application restart without its runs going through "blocked" at each
    deployment.
- **16 December 2026: a number changed by hand.**
  - The tool keeps the old code when it raises the number, and did nothing when the person had raised
    it: the runs of the old version were blocked without a word (test of 15 December, M6).
  - The commit dialog now says how many unfinished runs use the version that goes, or which
    environment does not respond. "Keep the old code" writes `<slug>.v<N>.workflow.ts` and its line
    in the module, as drafts of the same commit. It is offered, not done: the number may have been
    raised once the old version had no run left.
  - A slug that changes is said the same way, without the button: kept beside the new one, the old
    workflow would start at each event too.
