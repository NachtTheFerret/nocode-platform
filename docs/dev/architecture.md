# Architecture

```mermaid
flowchart LR
  B["Browser<br/>apps/web"] -- "/api" --> A["API<br/>apps/api"]
  A --> P[("PostgreSQL")]
  A -- "EXECUTOR_SECRET" --> E["Execution server<br/>apps/executor"]
  E --> G[("Git repositories")]
  E --> D["Dev: the project's APIs"]
  A -- "ADMIN_API_KEY" --> D
  A -- "ADMIN_API_KEY" --> S["Staging, Production"]
  B -. "its own key" .-> L["Local: the user's machine"]
```

## Applications

| Folder            | Role                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- |
| `apps/web`        | The console: React, TanStack Router and Query, Tailwind, Base UI, CodeMirror           |
| `apps/api`        | Projects, environments, drafts, merge requests. The only one that writes to PostgreSQL |
| `apps/executor`   | Git, the checks, Dev and the language server: everything that runs the user's code     |
| `apps/supervisor` | Starts and restarts everything in the single Docker image                              |
| `apps/e2e`        | Playwright tests of the whole                                                          |

## Packages

| Folder                                  | Role                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------- |
| `packages/schemas`                      | The contract between the console and the API, in Zod                       |
| `packages/element-index`                | Reads the elements of a project from its code, and writes the visual edits |
| `packages/environment-reader`           | Reads the admin API of an environment, from the API or from the browser    |
| `packages/generator`                    | The starter project (`base/`), and what the tool writes in a project       |
| `packages/definition`                   | The no-code definition format, and its validation                          |
| `packages/workflow`                     | The durable engine. Generated projects have a copy of their own            |
| `packages/words`                        | The sentences said by packages, by key, in the language shown              |
| `packages/db`, `queue`, `env`, `logger` | The tables, Valkey and BullMQ, the configuration, the logs                 |

Packages have no build: their `exports` point to their sources. Those marked _browser-safe_ in
[AGENTS.md](../../AGENTS.md) never import Node.

## Ideas to keep in mind

- **The repository is the truth.** The tool keeps no second description of a project: everything it
  shows is read from the code, at a commit, with the drafts on top.
- **An unknown form stays code.** When the index does not recognise something, it shows as code and
  is kept as it is. It is never rewritten nor guessed.
- **PostgreSQL is the truth of the runs.** BullMQ and Valkey only wake the engine up. Losing Valkey
  loses nothing.
- **The user's code never runs in the API.** It runs in the execution server, as a system user of
  the project.
- **A project may be older than the tool.** The console reads the revision of its admin API first,
  and only asks for what it knows.
- **Secrets do not come back.** Keys and tokens are sealed with the address they are for. No answer
  and no log holds one.

## Where data lives

| Data                                     | Where                                               |
| ---------------------------------------- | --------------------------------------------------- |
| Projects, environments, drafts, requests | PostgreSQL of the tool                              |
| Repositories                             | Disk of the execution server, and the remote if any |
| Runs, steps, events                      | PostgreSQL of each environment, schema `wf`         |
| Preferences, key of Local                | The browser                                         |
