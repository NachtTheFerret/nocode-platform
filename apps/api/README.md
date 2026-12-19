# @repo/api

A NestJS 12 API on Express, built by the Nest CLI with Rspack. It is the only app that writes to the
database (role `app_rw`). Its routes are modules, validated and serialized with the zod schemas of
`@repo/schemas` (Standard Schema).

- `/health` (terminus) and `/docs` (Swagger).
- As it starts, it applies the pending migrations
  ([ADR 0005](../../docs/decisions/0005-migrations.md)).
- Security: the security headers and the CSRF protection of Nest 12.1. The API listens on `127.0.0.1`
  (`HOST`), and only answers requests addressed to `localhost`, to a subdomain of `localhost`, to an IP
  address or to a name of `ALLOWED_HOSTS` (separated by commas; a leading dot takes the subdomains): a page
  of another site that the DNS points at the machine (DNS rebinding) gets a 403.

To add a route: a module in `AppModule`, its zod schemas in `@repo/schemas` (with a `.meta({ id })`, the
name of the OpenAPI component), and method names that are unique across the controllers, since they name the
hooks of the front end. Then `pnpm turbo run generate` generates the client of the front end again. In the
tests, `apiClient(app)` of `src/testing.ts` calls the API.

Commands: `pnpm turbo run dev --filter=@repo/api`, with the `.env` that `pnpm bootstrap` writes, and
`pnpm turbo run openapi --filter=@repo/api`, which writes `openapi.json` for the client of the front end.

<!-- feature:queue -->

## Bus

`ValkeyModule` opens the connection to Valkey, which `/health` checks. The workers of the jobs (`defineJob`
of `@repo/queue`) rely on it.

<!-- end feature:queue -->

## Projects and environments

`ProjectsModule` (`src/projects`) keeps the projects of the tool, their applications and their environments
(tables `projects`, `applications`, `environments`), and what each environment deploys of each application
(`deployments`: an address, and for an API its key). It then relays to the console what the admin API of an
environment says of its runs (`/admin/v1` of the generated project). Projects and environments have an
identifier made from their name, numbered if taken and fixed afterwards (ADR 0017), or the one the form
gives (`new` is taken by the pages of the console).

- `POST /projects` creates a project with, if given, its applications (12 at most) and its first environment,
  in one transaction. `PATCH /projects/:id` renames it.
- `POST /projects/:id/applications` adds an application (409 if its identifier or name is taken, 400 beyond
  12), in a group or not. `PATCH` renames it and moves it between groups (`group` left out: it stays; `null`:
  it leaves), while its identifier and type stay. `DELETE` removes it, and each environment forgets its
  address and its key.
- `POST /projects/:id/environments` takes what the environment deploys of each application (`deployments`, each
  one once: a form that does not know one of them is out of date, 409). `PUT …/environments/:id` saves it the
  same way. An application the environment no longer deploys is forgotten, with its key.
- `GET` and `PUT /projects/:id/layout` keep the place of the boxes of the Flow, once for the project (64 at
  most); the last save wins, and the boxes of removed applications are forgotten.
- `GET|POST /projects/:id/views`, `PATCH|DELETE …/views/:viewId`: the saved views of the runs, a name and the
  conditions of the page, fifty at most.
- `POST /connection-tests` tries an address before it is saved, with the key in the body (never in the address)
  or the one the tool keeps for that application, at its own address only. It answers 200 with the state (`up`
  or the problem), the application that answered (`self`) and the response time, never 424.

An environment "On your machine" (`readByBrowser`, Local, ADR 0020) is read by the browser, with the key the
browser keeps: the API keeps its addresses, refuses a key (400) and never calls it, so its read routes answer 409. One per project, never deployed by the tool.

### Reading an environment

- The runs of an environment are a single list, because its APIs share the database. Only one of them reads
  it: the one with the highest revision that answers. If it fails as an environment fails, the tool goes to the
  next, and comes back to it after 30 s. Never an API where another application answers (`mismatch`: its `meta`
  says another identifier).
- The tool first reads the revision of the environment (`meta`, kept for 60 s), and only asks what it knows. What
  an older project cannot answer is `outdated`.
- `GET …/environments/:id/health` says how each application answers, and divides the runs among them by the
  workflows each one describes. A workflow that two describe counts for the first one declared (`claimedTwice`);
  one that none describes counts apart (`unattributed`); an application that describes a durable workflow the
  database does not know probably reads another database (`notInDatabase`), and its figures are not given. The
  response is shared for 5 s, and never 424: the problem of an application is in its row.
- `GET …/environments/:id/plan` gives what each API says of itself: read now, or else the last description kept
  (`deployments.plan`), with the problem of the read.
- `GET …/runs` relays the conditions of revision 3, and `GET …/runs/facets` their counts (ADR 0018).
- `GET …/stats/runs|durations|steps|errors` relays the statistics of a period (revision 8, ADR 0026).
- `GET …/applications/:applicationId/metrics|logs` relays what an API measures of itself and the end of its logs
  (revision 9, ADR 0027), read from that API alone.
- `GET …/applications/:applicationId/routes` reads the routes of an API in the OpenAPI it serves
  (`/docs-json`), without its key.
- `POST …/applications/:applicationId/runs/:runId/cancel|pause|resume|retry|relaunch` and
  `PUT …/applications/:applicationId/workflows/:slug/enabled` relay the actions (revision 10, ADR 0028) to the
  API that runs the workflow, once each: a 404 or a 409 of the API goes back with what it says. Staging and
  Production receive them too: the console asks for the name of the environment to be typed.

### Failures

What fails in an environment answers 424 with its problem: `unreachable`, `refused`, `closed`, `incompatible`,
`failed`, `blocked` or `outdated`. A 400 of the project on a condition goes back as a 400, with the start of its
message. A missing run or step answers 404, unless the admin API is closed. Never 502 or 504, for an environment
or for a remote repository: Cloudflare puts its own page in their place, and the console would lose the problem.

### Keys and addresses

- The address of an environment is in http(s), without credentials, `?` or `#`, 2,048 characters at most; the
  tool keeps its origin and its path.
- The `ADMIN_API_KEY` of an environment (32 to 512 visible ASCII characters) is sealed in AES-256-GCM with
  `ENVIRONMENT_KEYS_SECRET`, which `pnpm bootstrap` writes (the supervisor does in the image): a copy of the
  database gives no key. The seal (format `v2`) is bound to the deployment and its address: changing the address
  in the database, or copying the key to another row, makes it unreadable instead of sending it elsewhere. The
  API never returns a key, in a response or in an error, and changing the address asks for the key again.
- A call waits 5 s at most, response included, and does not follow redirects, which could carry the key
  elsewhere: it says where they lead. It reads 16 MB of response at most, decompressed. Pages that ask for the same
  thing at the same time share one call, through a pool of open connections (undici), 6 at most per origin.
- The tool only connects to the addresses `ENVIRONMENT_ADDRESSES` allows; a refused one answers 424 `blocked`,
  with where it leads and why. It checks at the moment of the connection, on the address it connects to, without
  resolving the name a second time.
  - `any` (default) refuses what is never an admin API: the link-local ranges, where clouds serve the metadata of
    their servers, the other metadata addresses they publish, `0.0.0.0/8`, multicast, the reserved ranges, and the
    IPv6 forms that carry one of them. The list is in `src/projects/addresses.ts`.
  - `public` also refuses every address the internet does not route: the loopback, private networks,
    `100.64.0.0/10`, the documentation and test ranges. Choose it for a tool on a server whose environments are all
    on the internet (`-e ENVIRONMENT_ADDRESSES=public`, `docs/user/installation.md`). Keep `any` when environments
    run on the machine or the local network.

The tool has no accounts: never publish it without access control in front of it.

## The repository of each project

The executor (`apps/executor`, ADR 0020) holds the git repository of each project; the API calls it at
`EXECUTOR_URL` with `EXECUTOR_SECRET`, which `pnpm bootstrap` writes, the same on both sides. The `repositories`
table keeps the address of the remote repository and its token, sealed for that project and that address: opened only
for the request that needs it, and never returned to the page (only its last 4 characters are).

- `PUT /projects/:id/repository` gives the project its repository. `start: "empty"`: the tool writes the starter
  monorepo and commits it on `defaultBranch` then, if `remote` is given, pushes it to that repository, which must
  be empty. `start: "remote"`: the given repository, as it is. A failure leaves nothing behind.
- `PUT …/repository/remote` links an empty remote repository later and pushes every branch to it;
  `PUT …/repository/token` replaces the token, kept only if a fetch with it works; `POST …/repository/fetch`
  takes the branches of the remote again.
- `POST …/repository/branches`, `GET …/repository/tree` and `GET …/repository/file`: a branch from another, a
  folder and a file of a branch.
- What fails answers `{ statusCode, problem, message }`, with values and a key when the console can say it in its
  language: `executor_unavailable` (503), `remote_auth`, `remote_unreachable`, `remote_failed` (424),
  `remote_moved`, `branch_moved`, `branch_protected`… (409), `not_found`, `invalid`, `too_large`.
  `GET …/repository` answers even when the executor is silent, with `workspace: null`.
- Deleting a project first deletes its workspace in the executor: if it does not respond, 503, and the project
  stays.
- The image holds the base of the generator (`dist/generator-base`, copied by Rspack) and `oxfmt`, which formats the
  starter monorepo.

### Drafts

The `drafts` table keeps the drafts of the editor, by project, branch and path: their text (null for a deleted file),
the commit they start from (`base`) and the blob of the file at that commit (`baseSha`, null for a new file).

- `GET …/repository/drafts?branch=` lists the drafts of a branch, with their kind, whether they are behind (`stale`:
  the branch changed the file since) and whether they hold conflict markers. `GET …/drafts/file`, `PUT …/drafts`
  (the last save wins) and `DELETE …/drafts` read, save and discard a draft. A save says the columns the
  tool renamed since the one before (`renames`): the draft keeps them, and two in a row make one.
- `POST …/drafts/merge` merges a draft with the file at the head of the branch: it then starts from the head.
- `POST …/repository/commits` commits the named drafts on the head of the branch, with the author the page gives.
  It refuses a draft that is behind (`draft_stale`) or holds markers (`draft_conflicts`). Committed drafts go, except
  those saved again in the meantime. Their renames go with the migration as answers to drizzle-kit, which
  then asks nothing about these columns.

### Branches, checks, language server

- **Protected branches (ADR 0020).** Each environment carries the branch it runs (`branch`) and a `protected` flag.
  The branch of a protected environment refuses drafts, merges and commits (`branch_protected`, 409): it opens read
  only in the editor.
- **Checks (ADR 0019).** Each commit of the tool starts the checks of its branch in the executor, in the background:
  install, then types and lint. `POST …/repository/checks` runs them again, `GET …/repository/jobs` and
  `…/jobs/:jobId` give their state and the end of their logs.
- **Language server (ADR 0019).** `…/repository/lsp?branch=<branch>` is a WebSocket the editor opens: the API relays
  it to the executor with its secret, which the console never sees, and passes its closings on (4409: the branch is
  not installed yet). It refuses a page of another site (`Origin`) and a name that is not its own (`Host`).

### Dev

An environment "deployed by the tool" (`deployedByTool`, one per project) is Dev (ADR 0020, 0021): the executor builds
its branch and runs each API of the project, with its database. The API gives the key of each API and takes the address
the executor gives. It deploys Dev again after each commit on its branch, a fetch that moved it, an API added or
removed, or a change of branch; not after a new name.

`GET …/environments/:environmentId/dev` says the commit that runs, the head of its branch, its last deployment and the
state of each API with its logs; `POST …/environments/:environmentId/dev/deploy` deploys it again. When a repository is
created from the starter monorepo, the API has the executor write and commit its first migration, and answers once that
job has started.
