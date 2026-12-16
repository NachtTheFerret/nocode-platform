# 0025. A minimal project: applications and packages on demand

Date: 9 December 2026. Status: accepted. Changes a point of ADR 0017 (the "Main API" given to each
project) and keeps that of ADR 0022 on the administration.

## Context

The owner, on 9 December 2026:

- **No API imposed.** Creating a project must not impose an API: a user who does not want one does
  not have to have one.
- **Nothing useless.** A project must not carry a package it does not use: no `packages/db` without
  a database. The goal is a project as minimal as possible.

Today, a project starts from the whole base of the generator (`packages/generator/base`):

- an API in `apps/api`, "Main API", which "New project" imposes;
- the packages `db`, `env`, `logger`, `queue` and `workflow`;
- Postgres and Valkey in `docker/compose.yaml`;
- `pnpm bootstrap`, which writes the `.env` files, starts the containers and creates the first
  migration.

The same day, they asked whether the administration should be a separate API, created alone with the
project. That was their proposal of 22 November 2026, set aside by ADR 0022 with their agreement.
They keep it set aside, since the reason still holds:

- only the APIs write to the database and run the workflows;
- a project without an API therefore has nothing to administer;
- a separate admin application would be one more process to host in each environment.

## Decision

### The core

**A project starts from the core, and from nothing else.** The core is what an empty TypeScript
repository needs:

- `package.json`, with `format`, `lint` and `typecheck`;
- `pnpm-workspace.yaml`;
- `turbo.json` and `tsconfig.json`;
- `.oxfmtrc.json` and `oxlint.config.ts`;
- `.gitignore` and the README of the project;
- `tooling/tsconfig`.

"New project" no longer asks for a first application. Its "First application" field becomes a
choice: "None for now", by default, or an API, with its name and its folder. The "First start" only
does what the project has: the install always, the first migration if it has a database.

### The pieces

**The rest comes in pieces.** The first part that needs a piece brings it. The tool writes the files
of the piece as drafts, in the same commit as the part. The creation dialog says so beforehand:
"Also adds: the database (`packages/db`, Postgres)".

| Piece        | What it adds                                                                                             | Who brings it                         | What it needs                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| An API       | `apps/<id>`, its admin module, `pnpm bootstrap`                                                          | "New application"                     | `env`, `logger`, `tooling/rspack-config`, `tooling/vitest-config` |
| The database | `packages/db`, Postgres in `docker/compose.yaml`, the migrations                                         | the first table, or the engine        | `env`                                                             |
| The engine   | `packages/workflow`, `packages/queue`, Valkey in `docker/compose.yaml`, the workflows module of each API | the first workflow, event or function | the database, and an API                                          |

- **A piece brings those it needs.** The first workflow of an empty project thus brings the engine,
  the database and an API.
- **A workflow runs in an API.** Without an API, the workflow dialog offers to create one in the
  same gesture, with its name and its folder.
- **A table without an API is still allowed.** Nothing reads it as long as no API uses it, and the
  console says so.
- **The shared files receive the share of each piece.**
  - The catalog of `pnpm-workspace.yaml` receives the versions of the piece.
  - The services of `docker/compose.yaml`, and the file itself, come with the database and the
    engine.
  - The scripts `infra:up` and `infra:down` of `package.json` arrive with the first container.
  - `pnpm bootstrap` writes the `.env` files and starts the containers of the pieces present.
  - The `schema.ts` of `packages/db` exports the `wf` tables only with the engine.
  - The principle is that of the features of the template (ADR 0012), but it is the tool that
    writes, not a command.
- **The application types to come** (web, bot, mobile) will have their own pieces, on the same
  model.
- **The projects have no lockfile today.** Each job of the executor runs `pnpm install`, which
  installs what a piece adds. If a lockfile comes one day, the executor will commit it with the
  piece.

### Removing a piece

**Never by itself.** A piece is unused when no part needs it and no file imports its packages
(`@repo/db`, for example).

- The home page of the editor and the "Repository" tab of the settings list the pieces of the
  project. An unused piece carries "Unused" there, and the "Remove" button.
- Removing writes the deletion of its files as drafts, and the "Changes" dialog commits it like the
  rest.
- Removing the database touches no data of an environment: only the code goes.

### The administration stays in each API

ADR 0022 does not change: `/admin/v1` is a module of each API. It serves what the project has:

- `meta` and `app`, always;
- the data (`tables`) with the database;
- the workflows, the runs, the engine, the test mode and the statistics with the engine.

`meta.features` says so. A later revision of the admin API also names the routes of revision 0
(`workflows`, `runs`), so that an API without an engine can leave them out.

The console does not ask for the runs of a project without an engine. Its pages say so, with the
gesture that brings it, instead of an error: "This project has no workflow yet", then "New
workflow".

### The environments

- **Dev deploys the APIs of the project.** Without an API, it deploys nothing and says so: "Nothing
  to deploy: the project has no application yet".
- **The executor creates the database and the Valkey of Dev** only for the pieces present. It skips
  the "Database" step of a project without a database.
- **Local does the same with `pnpm bootstrap`.** Staging and Production deploy what the repository
  holds.

### The existing projects

They keep all their pieces. The tool only shows them those that are unused, with "Remove". Nothing
is migrated: neither their code nor the database of the tool.

## Options set aside

- **An admin application created alone with the project** (`apps/admin`): set aside by ADR 0022, and
  again on 9 December 2026 (above).
- **Keeping the whole base and removing on demand**: the project would carry by default what the
  owner does not want to see in it.
- **Removing a piece as soon as it is no longer used**: a file written by hand may use it without
  the index seeing it. The user decides.
- **Asking for the pieces at creation** ("Database", "Workflows" boxes): the user does not know yet
  what they will need. The part that needs it does.

## Consequences

The work is done in this order, each stage leaving today's projects intact:

1. **The generator.** The base is split into a core and pieces: a list of the paths of each piece,
   and the share of each one in the shared files. `projectFiles` gives a project with the pieces
   asked for, and `pieceFiles` the files of a piece for a project. The admin module is split
   likewise. `check-project` checks the core alone, the core with the database, the core with an API,
   then the full project. The tests of the generator cover each combination.

   Done on 16 December 2026 for the core alone and the core with the database. To do: the API alone
   and its admin module. Until then an API brings the database and the engine. Nothing calls
   `projectFiles` yet: the tool still creates full projects.

2. **The executor and the API of the tool.** The jobs skip what the project does not have (the
   migration, the database of Dev, the start without an API). "New project" can create a project
   without an application.
3. **The console.**
   - "New project" without an imposed application.
   - The dialogs "New table", "New workflow", "New event" and "New function" bring the missing
     pieces, and say so.
   - The pages of a project without an engine or without an API say what is missing.
4. **Removing an unused piece.**

ADR 0017 gave "Main API" to each project: a project no longer has an application until the user
creates one.
