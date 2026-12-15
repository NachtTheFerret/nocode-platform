# 0017 — The applications of a project in the tool

- Date: 11 November 2026
- Status: accepted; ADR 0022 changes it on one point: a single key per environment, shared by its
  APIs, instead of one per deployment; ADR 0025 on another: a project has no application until the
  user creates one, instead of the "Main API"

## Context

The owner decided to arrange the console as Project → Environment → Applications (the "Console by
application" batch, `docs/nocode/design.md`, section 7). Until then, an environment kept one address
and one key: those of one of its APIs. A generated project can have several, plus web applications,
and each has its own address and its own `ADMIN_API_KEY` in each environment.

## Decision

- A project has **applications** (`applications`), declared by hand as long as the tool does not
  read the definition: an identifier (that of `apps/<id>.json`, which the admin API gives), a name
  and a type (`api` or `web`), fixed at creation, except the name.
- A **deployment** (`deployments`) is an application in an environment: its address, and for an API
  its sealed key and the last description it gave (`GET /admin/v1/app`, never a run). No row: the
  environment does not deploy it ("not deployed"). Its foreign keys carry the project on both sides:
  an environment cannot deploy the application of another project, the database itself refuses it.
- The key is sealed to the **deployment** and to its address (`${id}\n${url}`, format `v2`).
- Projects and environments have an **identifier** for the addresses of the console, made from the
  name at creation (`slugOf` of `@repo/schemas`), numbered if taken (`cafe`, `cafe-2`), never `new`,
  then fixed.
- The layout of the Flow was kept once per project (`flux_layouts`); the Flow in chains (batch 5 of
  the big test) has no boxes to place any more, and the table is removed.

## The migration of the existing environments

Three migrations in order: drizzle-kit adds the tables and the identifiers (empty), a migration
**written by hand** moves the rows, then drizzle-kit makes the identifiers mandatory and removes the
address and the key from the environments. It is the only exception to "`packages/db/migrations` is
not edited", approved by the owner on 11 November 2026: drizzle-kit adds and removes columns, it
does not move rows. It is made by `drizzle-kit generate --custom`, which keeps its snapshot.

- Each project that has environments receives the application `api`, "Main API".
- Each environment becomes its deployment, **with the id of the environment**: a key sealed for
  `${environment}\n${url}` opens for the deployment as is (SQL cannot seal again, the secret is only
  in the API). A `v1` key could still be read, and was sealed in `v2` at its first use; since the
  old forms were removed from the API (12 November 2026), it no longer opens: it is given again
  ("Replace").
- The identifiers are computed in SQL by the same rule as `slugOf`, the oldest first.

`apps/api/src/projects/migration.test.ts` plays these migrations on rows made as before them. It is
an exception to ADR 0005 ("the tests do not migrate by themselves"): it plays their SQL in a schema
of the process's own, in a transaction cancelled at the end, never through the Drizzle migrator, and
does not touch the tables the other tests share.

## Icon and colour (added on 12 November 2026)

A project and an environment take an icon and a colour (columns `icon` and `color`, empty by
default), chosen among those of the console (`PLACE_ICONS`, `PLACE_COLORS` in `@repo/schemas`): a
fixed palette rather than a free colour, so that each one reads at 4.5:1 in both themes. The colour
of an environment is the accent of its pages (a line at the top of the header, the switcher, the
sidebar). A Production without a colour keeps the magenta it had, recognised by its name as before:
no row is rewritten.

## Groups and modules (added on 12 November 2026)

The owner wants to arrange the applications of a project and the workflows of an application.

- An application joins a group, or none (column `group`, a free name of 50 characters at most):
  applications are declared in the tool, and so are their groups. A group has no table of its own:
  it exists while an application carries it, and the settings of the project suggest the existing
  ones. The sidebar, the project overview and the filter of the Workflows page show them, those
  without a group first, then each group by its name.
- Modules come from the definition, the source of truth: the generator gives the module of each
  workflow to its admin description (`workflows[].module`, none at the root) and files the routes of
  each module under its path in the OpenAPI (`@ApiTags`). The console groups workflows and routes by
  module, the root first. A module is added in the definition, not in the tool.

## Consequences

- The API migrates as it starts, with no way back: before delivering this version, copy the database
  of the tool (README, "Delivery").
- As long as the console does not declare the applications, an added environment deploys the first
  API of the project, declared `api` "Main API" if it has none, and the API of the tool answers as
  before.
- Revision 2 of the admin API says which application answers: an address that leads to an
  application other than the one declared will show.
