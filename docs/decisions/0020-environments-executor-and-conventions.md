# 0020. Four environments, the executor and the conventions of the code

Date: 15 November 2026. Status: accepted. Completes ADR 0019, and replaces the points of it listed
below. Its section "The infrastructure" is replaced by ADR 0021: a single image. Revised on 22
November 2026: each module arranges its workflows and its events in its folders (see "Revision of 22
November 2026"). Revised on 9 December 2026: the test mode follows the environment chosen, Local or
Dev (see "Revision of 9 December 2026").

## Context

After ADR 0019, the mock-up of the tool was reworked entirely, console included, over several rounds
of notes by the owner. It stands on the page "Maquette finale" of the canvas "Éditeur de workflows":
60 screens in 10 groups.

Along the way, the owner settled:

- the environments;
- the infrastructure;
- the conventions of the code;
- several details of the editor and the console.

This ADR gathers them before the development. The decisions on the engine hold: an in-house engine,
Postgres as the source of truth, BullMQ only for the wake-up, the `wf` tables.

## Decision

### Four environments: Local, Dev, Staging, Production

- **Local is the project on the developer's machine**, on the `dev` branch by default. It runs what
  the developer has fetched with git (`pnpm dev`), and the tool does not deploy it.
  - **The console reads it directly from the browser**, on `http://localhost:<port>`, even when the
    tool is hosted on a remote server. Its data never goes through the server of the tool.
  - **Its admin key** stays in this browser.
  - **The test mode runs on Local, and on Dev** (revision of 9 December 2026): breakpoints, "Advance
    the time", sending events, test database. It runs all the applications of the project together.
    The tool does not start the local project: it shows "Connected to your local project", or "Start
    it with pnpm dev".
- **Dev is the application the executor runs** (below), redeployed at each commit on the `dev`
  branch. Its address and its key are automatic.
- **Staging (`staging`) and Production (`main`)** are deployed by the developer, with the hosting
  provider of their choice. The tool does not deploy them: it reads them through their admin API.
- **The default branch and the protection** of an environment are changed in its form. The
  "Repository" tab of the project settings shows them for reading, with a link to each environment.
  Staging and Production are protected.
- **The colours**: Local #54cc8e, Dev #4fc1c9, Staging #9499a0, Production #e787d3.
- **The four come with the project** (December 2026): they are created with it, in this order, and
  leave with it. None is added, none is deleted alone.
  - **Can be changed**: their name, their icon, their colour, their branch, their protection, and
    the addresses and keys of Staging and Production.
  - **Do not change**: their identifier (`local`, `dev`, `staging`, `production`), which is in the
    addresses of the console, and what they are (read by the browser, deployed by the tool, deployed
    by the developer).
  - **Dev waits for the repository of the project**: the tool deploys it as soon as the repository
    is created. "Redeploy" tries again if the executor could not.
  - **The editor opens on the branch of Local**, `dev`, when the repository has it: Production
    protects `main` from the creation of the project.

### Reading Local from the browser

- **The browser calls `localhost` directly.** In development mode only, the admin API of the
  generated projects accepts these calls:
  - the header that allows a page of any site, without a cookie: the key protects the API, and
    another site does not know it. The tool can thus be hosted anywhere without setting anything in
    the project;
  - the header Chrome requires for an access to the local network.

  Chrome asks for the permission once. Firefox grants it. Safari, stricter, remains to be checked.

- **The tool checks who it is talking to.** At the first connection, `GET /admin/v1/meta` must
  answer the same project. It also says which branch the developer has checked out. For now, the
  tool compares the identifier of the application that answers (`meta.app.id`) with the one it
  expects.
- **Local is one of the four environments of the project**, apart from Dev. The tool keeps its
  addresses, never its key, and never calls it: its read routes answer 409 for it. `pnpm bootstrap`
  gives the same key to each application of the project: the browser keeps one.
- **The browser reads Local with the same code as the server.** The reading of an environment (the
  reader of the admin API, the health, the routes) is in a shared package,
  `@repo/environment-reader`. The client of the console serves from the browser the routes of an
  environment read by the browser, with the same answers as the API of the tool.
- **The tools of the test mode** (breakpoint, advance the time, send an event, reset the database)
  are routes of the admin API active in development, and in Dev, which the executor starts with
  `ADMIN_TEST_MODE=on` (revision of 9 December 2026).
- **A local project that is off** erases nothing: the console shows "Your local project does not
  respond", with the last values greyed.
- **The site first.** A desktop application will come later, wrapping the same web application with
  Electron or Tauri. It will also be able to read the files, start `pnpm dev` and do without the
  permissions of the browser.

### The infrastructure

The tool starts with docker compose, in the same way on the owner's machine and on a server.

- **The container of the tool** carries the API and the site: the console, the editor, the drafts,
  the projects and the environments, as well as the relay to the admin APIs.
- **The database of the tool** (Postgres and Valkey) is reserved for the tool.
- **The executor** is a separate container that does all the work of the projects: git,
  `pnpm install`, `tsc`, the lint, `nocode check`, the language server of the code editor,
  drizzle-kit and the migrations.
  - **Each project** has its folder and its system user, with limits of memory, processor and
    duration.
  - **The tool only talks to it** through a closed list of actions, on the internal network: never a
    free command.
  - **The code of the projects** (install scripts, Dev application) never sees the database or the
    secrets of the tool.
  - **No access to the Docker daemon** is needed.
- **Dev of each project** runs in the executor, with its own database.
- **Later, with several users,** the executor may give each project a container or a micro-VM,
  behind the same list of actions.

### The repository and the commits

- **A project can start without a remote repository.** Its code then lives in the executor, with a
  local git and without an in-house git server. A repository is linked later, and the tool warns as
  long as the code only lives there. The linked repository may be empty, or be an existing monorepo.
- **The commits** carry the name and the email set in the tool (kept in the browser) until the
  accounts arrive. The accounts will be necessary before hosting the tool on a server open to
  others.
- **An option of the project** can impose a convention on the commit titles (Conventional Commits,
  or a regular expression).

### The applications

- **The applications are the folders `apps/*` of the repository.** "New application" creates the
  folder from the API model of the project.
  - The tool reads them again on the default branch when a page of the project opens (revision of 7
    December 2026). A folder is an API if it depends on `@nestjs/core` and on `@repo/workflow`, a
    site if it depends on `vite`. The others are "Not recognised", with their reason.
  - It reads them on the branch of Dev too (N3 of the sixth gardening test, 16 December 2026). An
    application made there ran only once it was merged into the default branch, that of Production.
    When the two branches disagree on a folder, that of Dev says what it is. A folder is gone once
    it is on neither. Dev only builds and runs those its own branch has: asked for one it does not
    find, turbo builds none.
  - The `applications` table keeps what the code does not say: the name in the console, the group,
    and the addresses and keys of each environment. A folder that is gone leaves its row, "No folder
    in the repository", until it is deleted. It cannot be deleted as long as its folder is there.
- **The address and the key** of each application are entered for Staging and Production. Those of
  Dev are automatic. For Local, the address is `localhost` and the port of the application.
- **Site stays "To come"** as long as the web type does not exist.

### The conventions of the code

- **Only TypeScript, no more JSON.** The Zod schemas of `packages/definition` only remain the
  in-memory model of the editor.
  - No compatibility is kept with the old format or with the projects generated so far.
  - The example project Boutique is rewritten in these conventions.
- **An element is recognised by the suffix of its file**, arranged in any folder:

  | Suffix         | Element     | Form                        |
  | -------------- | ----------- | --------------------------- |
  | `.workflow.ts` | a workflow  | a `@Workflow` class         |
  | `.function.ts` | a function  | a `@WorkflowFunction` class |
  | `.event.ts`    | an event    | `defineEvent`               |
  | `.table.ts`    | a table     | a Drizzle table             |
  | `.type.ts`     | a data type | a named Zod schema, later   |

  The folder `packages/db/src/tables/` keeps the tables, because the database is shared. ~~The
  folders `workflows/`, `events/` and `functions/` disappear.~~ Each module arranges its workflows
  in its folder `workflows/` and its events in its folder `events/` (revision of 22 November 2026).

- **The blocks disappear.** All reusable code is a function (`@WorkflowFunction`), whether it is
  written in the editor or by hand.
  - Called from a workflow, a function counts as one step.
  - ~~A function written by hand is read like a workflow: the editor breaks it down into steps, and
    only what it does not recognise stays a code block.~~ A function only has actions, not steps: a
    workflow has steps, and each one its actions, while each method of a function is the body of a
    single step, that of the workflow that calls it. The editor reads it like the actions of a step
    (Read, Insert, Update, an HTTP call), and what it does not recognise stays a "Code" action
    (revision of 8 December 2026, by the owner).
- **The data types (later)** are declared in `packages/types`.
  - The field of a type can be another type.
  - All the tables of fields have an "Array" box: inputs, outputs, payloads, fields of a type,
    columns of a table (Postgres arrays).
- **The engine and the base of the generated projects** are changed in nocode-platform:
  `packages/workflow` and `packages/generator/base`. Nothing goes through template-monorepo, which
  has nothing to do with this project.

### The data and the table events

- **The "Database" page** of an environment has three tabs: Data, Schema and Engine.
  - **"Data"** goes through a table: choice of the table, search, sort, filters, columns to move or
    hide.
  - **In Local, in Dev and in the environments that are not protected**, rows are added, changed and
    deleted there.
  - **In a protected environment**, it is "Read only: protected environment".
  - **The schema** (columns, relations) is not changed there: it is changed in the editor, on the
    table, and the migration goes with the commit.
  - This data goes through a new revision of the admin API.
- **A table offers its events** (`orders.inserted`, `orders.updated`, `orders.deleted`), disabled by
  default.
  - Enabling them adds the event to the code of the project: a draft to commit.
  - The event is emitted by a **Postgres trigger**, created by the migration, which writes in the
    outbox of the engine in the same transaction as the write.
  - It therefore catches all the writes, even outside the application.
  - The schema of the `wf` tables does not change: the trigger only adds rows to it, like
    `ctx.emit`.
- **A table declares its relations** (`orders.product_id` → `products.id`), and the schema diagram
  draws them.

### The editor and the console

- **The editor needs at least 1,024 px.** On a phone or a tablet, it shows "To be done on a wider
  screen". The console stays available on phones and tablets.
- **A single palette, Ctrl K** ("Go to…"), for the files, the elements, the pages, the runs and the
  commands.
- **A single format for read only**: "Read only: <reason>".
- **The creation dialogs** only ask for the identity: name, slug, trigger and folder. The fields are
  added next, on the page of the element.
- **The page of a workflow in the console** shows the flowchart of the deployed code, read only
  ("Read only: deployed code", "Open in the editor"), then, later, the runs laid on its steps.
- **Every action of the tool goes through its API**, with permissions. The future MCP connector and
  the AI assistant will be mere clients of it: the AI writes drafts, does not commit without
  permission, and each of its actions is marked in the journal of the project.

## What this ADR replaces in ADR 0019

- **The conventional folders** (`workflows/`, `events/`, `blocks/`): replaced by the file suffixes.
  Reviewed on 22 November 2026: the suffixes stay, and each module again arranges its workflows and
  its events in `workflows/` and `events/`.
- **The blocks written by hand** (`defineBlock`): replaced by the functions.
- **"One isolated Docker container per project" and the proposal "Docker without the key of the
  house"** (executor behind a proxy of the Docker socket): replaced by a single executor, without
  access to Docker, with a folder and a user per project.
- **The changes of the engine going "through the template"**: everything is done in nocode-platform.
- **The test mode on a separate Test environment**: it runs on Local and on Dev.

## First batch of code

In order:

1. **The execution server**: the container of the executor, the list of actions, one job at a time
   per project, the limits, the docker compose of the tool.
2. **The repository**:
   - create a project without a remote repository (local git in the executor), or link a URL with
     its token;
   - fetch and push;
   - the explorer of all the files;
   - the code editor (CodeMirror, with the language server of the executor).
3. **The drafts** per branch and per file, the "Changes" dialog and the commit, the branches and the
   protected branches.
4. **Dev** redeployed in the executor at each commit on `dev`.

Next will come:

- Local read by the browser, and the test mode;
- the index of the elements, then the flowchart and the stack for reading;
- visual editing;
- the functions and the calls of workflows;
- the data and the table events.

## Consequences

- **The design (sections 2, 3 and 7) follows this ADR.**
- **The new dependencies**, each to be validated by the owner when the code is written: the
  CodeMirror packages, an LSP client and a TypeScript parser.
- **The tests:**
  - the round-trip tests on Boutique (read, print again, find the same file) come before any visual
    change;
  - the tests of the executor cover the isolation between two projects, the limits, and a job that
    fails;
  - the bulk of the tests is done before the owner tests for themselves.
- **The open points** are the vocabulary ("Undo", "To undo", "On failure", "Always"), which the
  mock-up applies, and Safari for the reading of Local.

## Revision of 22 November 2026

The owner wants tidy folders: **each module arranges its workflows in its folder `workflows/` and
its events in its folder `events/`**, and not all its files side by side.

- **Per module, not for the whole application**:
  `apps/api/src/orders/workflows/create-order.workflow.ts`,
  `apps/api/src/orders/events/order-created.event.ts`, `apps/api/src/orders/shipping/workflows/…`
  for a submodule.
- **The root** arranges its own in `apps/api/src/workflows/`, beside the connection of the engine
  (`workflows.module.ts`), and in `apps/api/src/events/`.
- **A shared package** arranges its events in `packages/<module>/src/events/`, like its blocks in
  `blocks/`.
- **The suffix is still what says what a file is**: the index of the elements recognises it in any
  folder, and a file written by hand elsewhere is still read.
- **The functions** will likewise go in `functions/` when the generator writes them.

## Revision of 9 December 2026

The owner, while testing from Dev, came upon the test mode of Local: "the tests on dev must reflect
dev". **The test mode follows the environment chosen in the project: Local or Dev.** Staging and
Production have none: they are tested on the deployed application itself, from the `staging` or
`main` branch.

- **Dev opens its test mode.** The executor starts it with `ADMIN_TEST_MODE=on`, beside
  `ADMIN_DATA_WRITES`. Without this setting, an application started in production mode has no test
  mode: Staging and Production stay as before. `ADMIN_TEST_MODE=off` closes it in development.
- **The tool relays the test mode of Dev**, like its other routes, with the key it keeps: routes
  `/projects/:projectId/environments/:environmentId/applications/:applicationId/test/…`. It refuses
  Staging and Production (403), and Local (409), which the browser reads itself.
- **The browser answers the same routes for Local**, with the same reader
  (`@repo/environment-reader`): the console calls the test mode in the same way in both
  environments.
- **In the editor, "Test" targets the environment of the console**, the one the sidebar shows, and
  the header says so: "Test mode · Dev". On Staging and Production, "Test" is unavailable and says
  why, as on a Local that this browser has not linked yet.
- **A Dev deployed before this setting** does not have its test mode yet: the console says to
  redeploy it. **A project generated before this setting** does not read it: redeployed, its Dev
  stays closed as long as its code has not taken it up (`apps/api/src/env.ts` and what depends on
  it, like the base of the generator).
