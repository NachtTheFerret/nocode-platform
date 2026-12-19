# 0032. Kinds of application: a platform open to any language

Date: 19 December 2026. Status: accepted on 19 December 2026 (the owner validated the plan "Ouvrir
le cœur à tout langage" as is). Changes ADR 0017 on one point: the type of an application is its
family, and a kind, read from `@repo/app-kinds`, says what it can do. Steps 1 to 3 of 5 are built;
the others come in their own pull requests.

## Context

The owner wants the core of the platform to take any language and any framework, with a Python API
as the first test, and the addons of later (other kinds of application, blocks of workflows,
presets) in mind. Their notes also ask for Express, Next.js and Discord.js, and for the console to
say the exact kind of an application ("API (NestJS)") with its folder.

Today an application is an `api` or a `web`, and NestJS is written in many places:

- the folders of `apps/` are recognised by their dependencies, in the API of the tool;
- the executor installs with pnpm, builds with Turborepo, starts `node dist/main.js` and migrates
  with `node dist/migrate.js`;
- the editor's language server is `tsc --lsp`, and `@repo/element-index` reads TypeScript only;
- the generator has one model of application, the NestJS API of `base/apps/api`;
- about fifty places of the API, the reader of the environments and the console test
  `type === "api"` to mean "it serves the admin API".

What a platform needs of an application is already free of its language: the admin API,
`/admin/v1` (ADR 0020, 0022, 0027), and the `wf.instances` table.

## Decision

### A kind is an entry of a registry

`packages/app-kinds`, browser-safe and without dependency, describes each kind: its identifier, its
name, its family (`api`, `web`, later `bot`, `mobile`…), its language, what it can do, and how its
folder is recognised. NestJS and Vite are its first two entries.

### The platform asks what an application can do

A place that needs to know whether an application serves the admin API asks `servesAdmin` (or
`familyCan(family, "admin")`), not whether it is an `api`. As long as only the family is kept, a
family can do what all its kinds can. The display (icon, "API" or "Web") still goes by the family.

### The steps

1. **This ADR, the registry, and the places that asked the type** (no change of behavior).
2. **The contract of the admin API**: an OpenAPI in the repository, what each application can do
   said in `GET /admin/v1/meta`, and tests of the contract any application can be played against.
3. **The executor runs the commands of the kind** rather than `node dist/main.js`; the single image
   gets Python 3.12 and uv.
4. **FastAPI**, a guest (below): its kind and its model in the generator (4a), then "New
   application" and `pyright` in the editor (4b). Keeping the kind with the application takes a
   migration that moves rows, written by hand: it needs the owner's approval (ADR 0017).
5. **The console**: "API (FastAPI)" and the folder of each application, its tabs by what it can do,
   the user documentation.

### TypeScript is native, the other languages are guests (19 December 2026)

The owner feared a "gas factory": every language at the depth of TypeScript would multiply the
models, the shared libraries, the engine, the reading of the code by the editor and their tests.

- **Native: TypeScript.** The whole tool: the visual editor, the workflows, the tables, the
  generator, the shared packages (`db`, `workflow`, `env`, `logger`). Express, Next.js or
  Discord.js would be kinds of this level.
- **Guest: any other language.** The tool recognises the application, builds it, runs it in Dev and
  watches it through the features of the admin API it lists. It brings its own libraries in its
  folder (SQLAlchemy for FastAPI), not a package of the project per language. It talks to the rest
  over HTTP and the events, and uses the same Postgres.
- **The tables stay those of `packages/db`**, and their migrations the only ones: a guest reads them
  from Postgres as it starts (SQLAlchemy's automap), rather than declaring them again.
- **Set aside**: a library generated per language, and workers of the engine in other languages;
  taken up only for a need that shows.

### What is left for later

- **Workflows in Python**: the engine is TypeScript. A workflow calls a Python API through an HTTP
  step in the meantime.
- **The flowchart and the forms for Python**: the editor shows its code, with the language server.
- **The loader of addons**: an addon will give entries of the registry; only their shape is set
  now.

## Step 2: the contract of the admin API (19 December 2026)

- **The contract is the schemas of `@repo/schemas`** (`admin.ts`), which the platform reads every
  answer with. A separate OpenAPI file would be a second copy to keep in step; each API of the tool
  still serves its own OpenAPI.
- **Revision 20 lists every feature served**, those of revision 0 included (`runs`, `workflows`),
  and adds `explicit` to say so. An app of another kind lists only what it serves: an API without
  workflows serves `meta`, `meta.app`, `metrics`, `logs`, `explicit`, whatever its revision.
- **The platform asks `servesFeature`**, not the revision: an app without `explicit` (an API of the
  tool before revision 20) still serves its runs and its workflows without saying.
- **The runs of an environment are read through an API that serves them**, the highest revision
  first as before: an API of a higher revision that serves no runs is not the reader.
- **The health gives the features of each API**, and the console reads its measures and its log by
  them; one it does not serve says so, without asking to update the code of the tool.
- **`checkAdminContract`** of `@repo/environment-reader` plays the contract against any app through
  a GET it is given: its meta, then the route of each feature it lists, read with its schema. The
  FastAPI model of step 4 is tested with it.

## Step 3: the executor runs what the kind says (19 December 2026)

- **A kind says how Dev runs it** (`run` in `@repo/app-kinds`): the file its build leaves, the
  command that starts it, and the one that migrates the project with the file it needs. `node` is
  the executor's own Node. NestJS: `dist/main.js`, `node dist/main.js`, `node dist/migrate.js`.
- **The executor reads the kind of each application of Dev from its folder** (`runOf`), with the
  same recognition as the API: the deploy it is given does not change. A folder whose kind it
  cannot tell runs as every API ran before, as NestJS.
- **The single image has Python and uv**: the `python3` of its Debian and uv from its official
  image, with `UV_PYTHON_PREFERENCE=only-system` and `UV_PYTHON_DOWNLOADS=never`, so that a
  project never downloads a Python. A process of Dev gets nothing of the executor's environment:
  the FastAPI kind passes what uv needs in step 4.
- **Building stays with the project**: Turborepo runs the `build` script of each application, so
  a Python application's `package.json` calls uv there (step 4). The install and the build of the
  executor do not change.

## Step 4a: the FastAPI kind and its model (19 December 2026)

- **A guest is named by its `package.json`**: `"nocode": { "kind": "fastapi" }`. That file only
  gives Turborepo its scripts (`build`: `uv sync`, `dev`, `test`, `lint`), which call uv; its
  dependencies are in its `pyproject.toml`. `kindOfManifest` takes the kind named before the
  dependencies, for the API and the executor alike; a guest is never told by its dependencies.
- **Dev starts it with `uv run --no-sync python -m app`**, which serves it on `PORT`; its build
  leaves `.venv/pyvenv.cfg`. It has no migration of its own.
- **The model, `base/apps/fastapi`** (`guestApplicationFiles` of the generator): `/health`; the admin
  API at revision 20 listing `meta`, `meta.app`, `meta.instance`, `meta.commit`, `logs` and
  `explicit`, behind `ADMIN_API_KEY`, open to the console from a browser in development; its log in
  JSON lines on the standard output, the last 2,000 kept for `/admin/v1/logs`; the tables through
  SQLAlchemy's automap; its tests with pytest, ruff.
- **Not yet**: `metrics` (the measures of a Python process differ from those of Node: what to show
  is to decide), the registration in `wf.instances`, "New application" (4b).

## Step 4b: "New application" makes a FastAPI app (19 December 2026)

- **The request names a model**: `kind` of `createApplicationSchema`, `nestjs` or `fastapi`
  (`NEW_APPLICATION_KINDS`), `nestjs` when absent, as before there was a choice. The dialog offers
  both, NestJS first.
- **The kind is not stored**: the row keeps the family, `api`; the kind stays where the code says
  it, the `package.json` of the folder, read again at each read like the family. No migration.
- **A guest's model is its folder as it is**: no `turbo.jsonc` that orders its tests after those of
  the other apps, since its own do not touch the database of the tests. Its `.env.example` gives
  its `PORT`, which the dialog reads to offer the next free port, and the `ADMIN_API_KEY` that
  `pnpm bootstrap` fills in.
- **Not yet**: the language server of Python in the editor, the kind shown in the console (5).

## Step 5: the console names the kind (19 December 2026)

- **The read of the folders says each kind**: `kinds` of `ApplicationsRead`, the id of the kind of
  each application whose folder it found, by its id. Read from the code at each read, as decided
  in 4b; an application whose folder no read found has none.
- **The console shows it beside the family** ("API · FastAPI", "Web · Vite"), on the page of an
  application and in the table of the project, and the folder as `apps/<folder>`.
- **The tabs follow what the app serves**: an app that lists its features without `workflows` has
  no tab Workflows; its address for that tab shows its overview. Performance and Logs already
  followed `metrics` and `logs`.
- **The FastAPI model serves its OpenAPI document at `/docs-json`**, where the platform reads the
  routes of every API: its tab Routes works as a NestJS one's.
- **Not yet**: the language server of Python in the editor; what the overview shows of an API with
  no runs (today the sentence that says its runs are not counted).

## Consequences

- A new kind is an entry in `APP_KINDS` and its tests, then the steps above for what it brings.
- `APPLICATION_TYPES` of `@repo/schemas` and `@repo/db` are `APPLICATION_FAMILIES`: the column and
  the API contract do not change.
