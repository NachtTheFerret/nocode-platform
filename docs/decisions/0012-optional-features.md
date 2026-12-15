# 0012 — Optional features

- Date: 5 November 2026
- Status: accepted

## Context

The template delivered everything to each project: files (RustFS), images (imgproxy), the bus
(Valkey + BullMQ), the Discord bot and an example of notes that connected them; soon authentication
and backups. Many projects want only part of it. Removing a block by hand was long and risky:
outside its own folders, the files block touched 36 shared files, the bus 20, the images 17 and the
bot 11.

We want to:

- choose the features as a project starts (`pnpm bootstrap`);
- add or remove one later;
- get the improvements of the template without cherry-picking by hand.

## Decision

### The core and the features

The core is always there: the API (its health and its documentation), the front end (a page that
shows the state of the API), Postgres with its two roles (the read-only role serves any reader),
`schemas`, `env`, `logger`, `db`, Caddy, the e2e test and the tooling. There is no example any more:
a project starts from an empty API.

A feature is what a project takes or leaves as a block. Two things that always go together make a
single feature; if one makes sense without the other, they are two.

| Feature    | Content                                                           | Depends on |
| ---------- | ----------------------------------------------------------------- | ---------- |
| `files`    | RustFS storage, `POST /files`, `@repo/storage`, `@repo/files`     | nothing    |
| `images`   | imgproxy, `/img`, `imageUrl` and `imageSrcSet`                    | `files`    |
| `queue`    | Valkey, BullMQ, `@repo/queue` (`defineJob`), the API's connection | nothing    |
| `bot`      | `apps/bot`                                                        | `queue`    |
| `email`    | `@repo/email`, Mailpit in dev (ADR 0013)                          | nothing    |
| `auth`     | Better Auth, roles, pages of the front end (ADR 0014)             | nothing    |
| `backups`  | restic in production (ADR 0015)                                   | nothing    |
| `workflow` | durable workflow engine, `@repo/workflow` (ADR 0016)              | `queue`    |

The bus is a feature the bot depends on, as others may. `defineJob` (validation when sending and
receiving, five attempts, immediate refusal when Valkey does not respond) replaces the job of the
former example.

### The manifest

`scripts/features/manifest.ts` describes each feature: its description, the features it depends on,
the paths it owns (a path owned by two features exists only with both) and the dependencies it adds
to each `package.json`, which JSON does not allow to mark. The catalog entries that no
`package.json` uses any more, templates of the generators included, are removed automatically.

A pseudo-feature `template` marks what only the template holds: its migrations and the CI jobs that
try the features. No project installs it.

### The markers

In the shared files, the code of a feature is surrounded by two comments:

```ts
// feature:<name>
import { FilesModule } from "#src/files/files.module";
// end feature:<name>
```

`# feature:files` in YAML, in the `.env.example` files, the Caddyfile and the shell scripts;
`<!-- feature:files -->` in Markdown; `{/* feature:files */}` in JSX. Blocks can be nested. The
Turbo configurations that need it become `turbo.jsonc` files.

Two constraints come from oxfmt:

- it sorts the imports and moves an import with the comment before it: an import in a block keeps
  its sorted place, one block per import if need be;
- in Markdown, an HTML comment cuts a list or a table: a block surrounds whole paragraphs, lists or
  tables, with a blank line around its markers.

Rendering a tree of files for a set of features means removing the paths and the blocks of the
others, then formatting with the oxfmt of the project. All the commands rely on this rendering. The
markers stay in the project: the commands that follow use them. A test of `pnpm test` checks that
each marker is closed and names a known feature.

### The state file

`template.json`, versioned at the root of the project, says what is installed and from which version
of the template:

```json
{ "version": "<commit of the template>", "features": ["files", "images"] }
```

The version is a commit of the template. `main` is never rewritten. The commands show the version
with `git describe`: `v1.4.0`, or `v1.4.0-3-g027145d` between two tags, once the template publishes
`vX.Y.Z` tags; they arrive in the projects under `template/`, beside their own.

The template itself has no state file: it is the source, with every feature.

### The commands

`pnpm features <command>`, in TypeScript run by Node ([ADR 0009](0009-native-node-scripts.md)); the
scripts import each other through `#scripts/*`, because Node does not resolve imports without an
extension. They commit nothing: no commit, no revert, no merge. You read the diff again, then commit
yourself.

- `list`: the features, installed or not, the version of the template the project has and the latest
  available.
- `add <name>`: adds the feature and those it depends on, at the version of the project, not the
  latest: it must match the core of the project. Then `pnpm install`, the migration of its tables,
  and `pnpm bootstrap`, which completes the `.env` files, starts its services and migrates.
- `delete <name>`: refuses if an installed feature depends on it. Removes its paths, its blocks
  (`.env` files included) and its dependencies, then runs `pnpm install`. If it has tables, asks for
  confirmation (or `--yes`): the generated migration drops them, with their data.
- `update [version]`: moves the whole project, core and features, to the latest version of the
  template or to the one given.

Writing to a file the project has changed is a three-way merge, done file by file by
`git merge-file`:

- for `add`, the base is the rendering without the feature, the target the rendering with it;
- for `update`, the base is the rendering of the old version, the target that of the new one.

Where the project and the template changed the same lines, conflict markers stay in the file, and
the command lists the files to resolve. A file the project deleted stays deleted. Git is used to
read the versions of the template (`git fetch template`) and to merge files, never to touch the
history of the project; this works with "Use this template", which creates a repository with no
history in common with the template.

### The bootstrap

On a fresh copy, `pnpm bootstrap [name]` asks which features to keep, or takes them from
`--features files,images`, `all` or `none`. A copy is fresh when it has no `template.json` and comes
out of "Use this template" (a single commit, not a shallow clone), or when `--features` or
`--template-version` is given. The bootstrap:

- finds the version of the template the project comes from: the commit of the template that has the
  same files, or the one `--template-version` gives;
- removes the features set aside, and what belongs only to the template;
- writes `template.json`;
- generates an initial migration from the schema kept: a new project has no deployed database.
  Without a table, the folder of the migrations keeps a README, because the API applies it as it
  starts.

It then goes on as before: `.env` files, infrastructure, migrations. Run again later, on a fresh
clone of the project or in the template, it does not touch the features.

### The migrations

In a project, the migrations are generated from its schema, never copied from the template: those of
the template serve only the template. The tables of a feature live in a file of their own
(`packages/db/src/tables/`). `add`, `delete` and `update` run `db:generate` when the schema has
changed; if drizzle-kit asks a question (a renamed column?), it is answered in the terminal. A
feature therefore cannot rely on a migration written by hand.

### The CI of the template

Three jobs, marked `template` ([ADR 0007](0007-infrastructure-in-ci.md)):

- `features`: a matrix that bootstraps the commit without any feature, with each one (and its
  dependencies), then with all of them. Each case goes through the formatting, the full check and
  the e2e, then builds its production stack and queries it through Caddy.
- `features-later`: a project bootstrapped without features receives them all through
  `features add`, and must have the same files as a bootstrap with all of them; it then removes them
  one by one, and must have the same files as a bootstrap with none. Only the migrations and the
  lockfile differ: a package added later takes the latest version the catalog allows, as any added
  dependency does.
- `fresh-copy`: the files of the commit, in a repository of their own with a single commit, as after
  "Use this template". The bootstrap, without options and in a terminal, finds the version of the
  template (served by a local repository, with a tag), asks the question and keeps the answer;
  `list` and `update` reach the template, whose tags stay under `template/`; running it again
  changes no tracked file.

## Options set aside

- **One branch per feature, merged on demand.** Without a history in common with the template, the
  merge fails or puts every file in conflict. Each fix of `main` would also have to be merged into
  each branch, and the combinations of features would never be tested together.
- **Removing with a commit, adding back with `git revert`.** It muddles the history of the project,
  no longer finds the commit after a squash or a rebase, brings back the code from the creation of
  the project, which may have become incompatible with its core, and cannot update.
- **Generators (`turbo gen`) or Copier.** The code of the features would live in templates
  (Handlebars, Jinja) that nothing lints or tests, and the template would no longer be a project
  that runs as is. Copier does inspire the chosen model, though: a file that remembers the version
  of the template, and an update through a three-way merge.
- **An update per feature** (`update files`). A feature more recent than the core of the project may
  depend on a change of the core: that combination would never be tested. `update` therefore moves
  the whole project to one version.
- **An optional example** (the notes as a feature). Set aside: a project starts from an empty API,
  and each feature is tested through its own routes.

## Consequences

- The markers add a little noise to the shared files, and stay in the projects.
- An index file that may export nothing (`schemas`, the schema of `db`) keeps an `export {}`, and an
  oxlint exception for it.
- `main` of the template must never be rewritten, nor its version tags, which `list` and `update`
  name.
- The CI of the template adds one job per set of features checked: longer, but it is what guarantees
  that each feature is removed and added cleanly.
- An update may leave conflicts to resolve, like a merge. The full check then says whether the
  project runs.
- `pnpm features update` replaces the section "Get an improvement of the template" of the README.
- A project created before this system adopts it by writing its `template.json` by hand. Its first
  update will have more conflicts.

## What followed

`email`, `auth`, `backups` and `workflow` were created directly as features, each with its ADR.
`auth` without `email` exists: the address is not verified there, and the forgotten password pages,
which belong to both, go.
