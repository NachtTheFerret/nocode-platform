# @repo/executor

The execution server of the tool
([ADR 0020](../../docs/decisions/0020-environments-executor-and-conventions.md)): it holds the git repository of each
project, and runs its Dev. A NestJS 12 app, built by the Nest CLI with Rspack, like the API.

Only the API calls it, with the secret `EXECUTOR_SECRET` in `Authorization: Bearer`: without it, 401; while it is not
set, 503 on every action. It runs no command that the API chooses: each route is a fixed sequence of commands.

## Workspaces

`WORKSPACES_DIR` is outside any repository: `/data/workspaces` in the image, and by default
`~/.nocode-platform/workspaces` on a developer's machine. Inside a repository, its `.gitignore` would hide the files of
the projects from their own tools, and their lint would find none: the executor reports it as it starts. It is not in
`AppData` on Windows, where what a packaged application starts writes to a folder of its own that the same executor
started from a terminal does not see.

Each project has a folder, `WORKSPACES_DIR/<id of the project>`, with a bare git repository, `repo.git`: each branch is
read and committed to without a checkout, and two actions on two branches do not get in each other's way.

| Route (`/v1/projects/:projectId/…`) | Action                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `PUT workspace`                     | Creates the workspace: empty on its default branch, or the branches of a remote repository      |
| `GET workspace`, `DELETE workspace` | Its default branch, its remote and its branches; deletes it                                     |
| `POST branches`                     | Creates a branch from another, pushed if there is a remote                                      |
| `GET tree`, `GET file`              | The content of a folder, of a file (UTF-8 text, otherwise binary without content; 2 MB at most) |
| `POST commits`                      | Writes files and deletes others, in one commit, then pushes it                                  |
| `POST status`                       | The blob of each path at the head of a branch: the drafts it has gone past                      |
| `POST merges`                       | A three-way merge of a draft with the file at the head (`git merge-file`), conflicts marked     |
| `POST fetch`                        | Takes the branches of the remote again: the remote is the reference                             |
| `PUT remote`                        | Links an empty remote to a project that had none, and pushes all its branches to it             |

- A commit says which commit it was prepared on (`parent`): if the branch has moved since, 409, and nothing is written. It
  only changes the files it names: a file in the place of a folder, which would erase it, is refused.
- A commit goes to the remote first, then its branch moves forward in the workspace. A refused push leaves it where it is:
  409, to do again after a `fetch`. The workspace never shows a commit the remote does not have.
- Remotes are in `https`, without credentials in the address: the token comes with each request, and only the git command
  that needs it sees it (`GIT_ASKPASS`).
- A project does one action at a time, and can be read meanwhile: opening a file does not wait for a slow remote. Two
  projects do not wait for each other.
- `DELETE workspace` first stops all that the project runs (the command of its job, its language servers, its Dev, then any
  process of its user).
- A 409 carries a `code` (`branch_moved`, `remote_moved`, `remote_not_empty`…), a 404 for a missing workspace
  `no_workspace`, a 502 the `reason` of the remote: the API makes the message of the page from them. A request carries 64 MB
  at most.

## Checks

`POST jobs` (`{ kind: "checks", branch }`) checks a branch in the background, as a CI would (ADR 0019); `GET jobs` and
`GET jobs/:jobId` give the state, the latest first.

1. **The code**: the head of the branch in `work/<branch>` of the project's folder; what git did not write there
   (`node_modules`) stays from one time to the next.
2. **The install**: `pnpm install`, with a pnpm store of the project's own.
3. **The checks**: `pnpm` followed by `CHECK_ARGS` (`turbo run typecheck lint` by default).

Each step runs as the user of the project, at low priority (`nice`), for `JOB_STEP_TIMEOUT_MS` at most (15 min). It keeps the
end of what it wrote, which the job already shows while it runs. A step that is stopped keeps it too, followed by the reason
and the limit; stopping takes with it what the command started. A failed step skips the next ones. One job at a time per
project, apart from the actions on its repository, which do not wait for it. Jobs live in memory: a restart forgets them.

The index of a branch folder is beside it, `work/<branch>~.index`, a name no branch can take.

## Migrations

`POST jobs` (`{ kind: "migrations", branch, name?, message, author, token?, hints? }`) writes the migrations of a project with
its own drizzle-kit, then commits what it wrote on the branch:

1. **The code** and **the install**, in the same folder as the checks.
2. **The generation**: `pnpm --filter @repo/db db:generate`. drizzle-kit never gets a terminal, so it asks nothing: a change it
   cannot tell from a rename stops it without writing anything. The job then keeps its questions (`questions`), read by two dry
   passes, and the next job gives the answers (`hints`, rename or add). The answers go through the shell of pnpm: their names
   only hold letters, digits and `_`. When drizzle-kit refuses an answer (a rename of a column that is not gone), the
   generation runs again without any, and asks.
3. **The commit** of the files of `packages/db/migrations` that the head of the branch does not have, or has differently. A
   branch that moved in the meantime refuses it; nothing new, no commit. Git lists and reads them as the user of the project,
   never the executor: a symbolic link, more than 1,000 files or a file over 2 MB fails the step.

The API starts it when a repository is created from the starter monorepo, because Dev cannot build without its first migration;
after a commit of the tool that changes the tables, with the columns the tool renamed as answers; and with the answers of the editor to earlier questions.

A migration may also reach a branch with no job, by a merge or a push. `GET jobs` then marks the last one of the branch that
could not write it (`settled`), by the rule that lets Dev go on, and the editor asks nothing more.

## Language server

A WebSocket, `/v1/projects/:projectId/lsp?branch=<branch>`, that only the API opens. Each connection starts the language server
of the project's TypeScript 7 (`tsc --lsp --stdio`):

- in `work/<branch>`, the folder the checks of the branch installed, as the user of the project, at low priority, with nothing
  of the executor's environment;
- the messages pass as they are, their files named `file:///projet/…` on the side of the editor: never a path of this machine;
- three at a time per project at most; a connection silent for 30 min closes, and the server stops with it.

A refusal closes the connection with a code the editor reads: 4401 without the secret, 4400 an invalid branch or project, 4404
no workspace, 4409 a branch not installed yet, 4429 too many connections, 4408 inactivity, 4500 a server that stops.

## Dev

`PUT dev` (`{ branch, apps: [{ id, adminKey }] }`) deploys the Dev of a project (ADR 0020, 0021). The executor answers 202 at once,
with the port of each application and the job to follow (`kind: "dev"`). Each deployment gives everything again. `GET dev` says
its branch, the commit that runs and the state of each application; `DELETE dev` stops it, then deletes its folders, its database
and its Valkey user after the job in progress.

1. **The code**: the head of the branch in `dev/a` or `dev/b`, whichever is not running. A branch the repository does not have is
   made from its default branch.
2. **The install**: `pnpm install`, with the store of the project.
3. **The build**: `pnpm turbo run build`, filtered to its applications.
4. **The database**: a Postgres role and database in the name of the project's user, which reaches only its own and creates
   neither; a Valkey user limited to the keys and channels of its prefix, without the `dangerous` commands.
5. **The start**: the old applications stop, the new ones start from the other folder (as the user of the project, at low priority,
   with 512 MB of JavaScript memory, and stopped then started again over 1 GB in all), then each must answer `/health` within `DEV_START_TIMEOUT_MS` (2 min): it migrates its
   database first.

- A failed build leaves the last built Dev running.
- Of two deployments in a row, the last one asked for keeps its keys. A configuration file that cannot be read is set aside and
  reported, and the other Devs go on.
- Each application receives `PORT`, `DATABASE_URL`, `VALKEY_URL`, `VALKEY_PREFIX`, `ADMIN_API_KEY` and `NODE_ENV=production`, and
  nothing of the executor's environment. Its port (`DEV_PORTS`, 4100 to 4999) stays the same from one deployment to the next.
- An application that stops starts again after 1 s, then after a wait that doubles, up to 30 s.
- As the executor starts, each Dev starts again from its last build, after stopping the processes that a sudden stop may have left.
- The configuration of each Dev (its keys, passwords and ports) is in `WORKSPACES_DIR/.dev/<id of the project>.json`, which only
  root reads: not in the folder of the project, which its user could change.
- The databases are made with `DEV_DATABASE_URL` (a role that can create roles and databases) and `DEV_VALKEY_URL` (a user that can
  run `ACL SETUSER`); without both, 503 `dev_unavailable`. The supervisor gives them in the image, `pnpm bootstrap` in development.

## Security

- Paths and branch names are checked before git sees them: no `..`, absolute path, `.git` or control character, nothing git would
  read as an option.
- The `GIT_ASKPASS` script is in a folder made for it at each start, which only the executor can change.
- Commands start without a shell, with a minimal environment (nothing of the executor's, above all its secret), without hooks,
  without the git configuration of the machine, with a limit of time (`COMMAND_TIMEOUT_MS`) and of output.
- In the image of the tool (ADR 0021), the executor runs as root: it creates one system user per project (`p_` and 24 hexadecimal
  digits of its id), which owns its folder, closed to the others, and runs the commands of the project as that user (`ISOLATE`,
  `auto` by default: as root on Linux only).
- The users live in the container, the folders in the volume. In a new container (an update), the executor makes the user of each
  project again as it starts, with the numbers of the owner of its folder: otherwise a project could take those of another and read
  its files.
- The executor, as root, reads and creates nothing in what the code of a project may have written: the user of the project does it.
  A link placed there leads nowhere that user could not already read or write.
- It only listens on `127.0.0.1`; the code of the projects, which runs in the same container, does not have its secret.

## Development

- `pnpm turbo run dev --filter=@repo/executor`: `pnpm bootstrap` first writes its `.env`, with the same `EXECUTOR_SECRET` as that of
  `apps/api`. Port 3200 by default (`PORT`), on `127.0.0.1` (`HOST`).
- Git 2.36 or later: `GET file` reads a file in a single process, `git cat-file --batch-command`. On Windows each git process costs
  about 30 ms, and the five there were before made every opened file wait 170 ms.
- The tests run the real git, on temporary folders, with local remotes (`ALLOW_FILE_REMOTES`, for tests only). Those of Dev need
  `pnpm infra:up`: they make real databases in the development Postgres and Valkey. They use fixed ports: run them in one checkout
  at a time.
- Some tests run only on Linux: `pnpm test:linux`.
- The `@repo/*` packages are bundled: their external dependencies must also be declared here (see
  `docs/decisions/0004-dependencies-of-bundled-apps.md`).
- Image: that of the tool, the `Dockerfile` at the root (`docs/user/installation.md`).
