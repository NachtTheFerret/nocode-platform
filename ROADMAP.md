# Roadmap

Where Nocode Platform stands and where it is going. This page is a direction, not a promise: there
are no dates, and the order can change with what users report. Ideas and votes are welcome on the
[Discord server](https://discord.gg/fVkY9T5tPs) or in an
[issue](https://github.com/NachtTheFerret/nocode-platform/issues).

Each item says what changes for someone who uses the tool. The decisions behind them are in
[docs/decisions](docs/decisions), and the full design in [docs/nocode/design.md](docs/nocode/design.md).

| Section                                 | Means                                                   |
| --------------------------------------- | ------------------------------------------------------- |
| [In progress](#in-progress)             | Started, or written and waiting for its release         |
| [Next](#next)                           | Decided and clear; it comes after what is in progress   |
| [Planned](#planned)                     | Decided, but later, or waiting for something else first |
| [Ideas](#ideas)                         | Not decided: to discuss before any work starts          |
| [Recently released](#recently-released) | What the last versions brought                          |

## In progress

- **The next release.** Already written, waiting for its test on staging: renaming a column or an
  event field also renames it in the code that reads it; a project can start without any
  application; a whole folder can be deleted from the explorer, and an application removed from the
  settings; an application of Dev that takes more than 1 GB of memory is restarted; a step that
  crashes its application three times in a row fails with the reason.
- **A minimal project** ([ADR 0025](docs/decisions/0025-minimal-project.md)). A new project starts
  with its core alone, and each piece (an API, the database, the workflow engine) comes with the
  first part that needs it. The generator can already make the core alone and the core with a
  database; an API without a database and the console come next.
- **Applications in any language.** Today an application is a NestJS API. The core of the tool is
  being reworked so that it can host any language and framework, starting with a Python API.
- **Small fixes** found in the last tests: changing the type of an existing column in the form, a
  removed application still shown in the menu, a few pages that keep stale data after a deployment.
- **Installation tests** on real machines and servers.
- **Merge requests on GitLab, Gitea and Forgejo**, tested against real servers (today only against
  fakes).

## Next

### A more consistent interface

- One layout for every list page, on the model of Runs: the title, the search and the views on one
  line, then compact filters, then the table or the cards.
- The same status icons, tooltips and menus everywhere; notifications as toasts that can be closed.
- Colors for each environment (Local green, Dev blue, Staging amber, Production pink), and syntax
  colors in every block of code, log and chart.
- Right-click on a row opens the same menu as its "⋯" button; resizable panels; drag and drop that
  starts after a short press, so that a click never moves anything by mistake.

### Branches instead of merge requests

- Merge requests leave the tool. Branches stay in the editor, with a way to merge one branch into
  another through git, with or without a remote repository; pull requests are left to GitHub, GitLab
  and the like.
- Dev follows its branch by itself; Local, Staging and Production are updated by hand.
- Updates of the tool's code in a project come as a branch to merge, with what changed and the risk
  of taking it or not.

### Projects and navigation

- The project switcher shows the most recent projects and remembers the environment used in each.
- A list view next to the cards, a short description on each card, and groups of projects (a
  client, "Internal") to filter and separate them.
- A project page that is a real first step into the project: a banner, and for each application and
  environment its branch, its status, its last update and commit, and a link to its settings.
- A settings page for each application (name, icon).

### Editor

- The code view as a real code editor: hover information (types, documentation), autocompletion,
  and lint errors shown where they are.
- The flowchart as the default view, also for functions and controllers, with errors and a
  right-click menu.
- A second explorer that lists the elements of the project (workflows, functions, tables,
  events), and a "+" menu to create any of them.
- A clearer branch picker and commit dialog.
- One reviewed vocabulary for the whole tool.
- Steps: a name and documentation for each step; references that show nested fields
  (`input.customer_id`) and favor the expected type; a condition builder with groups, a single
  AND/OR switch per group and drag and drop; the fields read by a step chosen in a JSON view.
- More step presets: aggregates (sum, average, min, max, count), "insert or update",
  offset or cursor pagination.
- Tables: change the type of a column, Postgres arrays, display names and documentation for tables
  and fields, constraints and indexes over several columns, custom formats (regular expressions),
  constraints that depend on the type of the field.
- A test mode with colored events and logs, the runs in the same panel, and resizable panels.

### Console pages

- Runs: the error as a tab of its own, shown as an API would return it.
- Workflows: five key figures at the top of a workflow, and charts for every workflow.
- Events and Flow: a detail view for an event, and a clearer drawing of the flow.
- Database: a home page with a card per table, saved views, import from CSV, XLSX or SQL, and an
  interactive schema that highlights the relations of a table.
- Dashboard: a clear state when Local is not linked.

### Settings

- A tag field and a group picker for projects.
- The access token of a repository entered once, then hidden, with the state of the connection.
- Editor options: default view, formatting, lint, theme.

### Code quality

- A full audit of the code: folders, consistency, factoring, performance, comments.
- Community files for GitHub: issue and pull request templates, a code of conduct.

## Planned

- **API routes in the editor**, in the manner of Xano: a `GET` or `PATCH` route made of actions,
  without a workflow, with a choice of access per route (an API key or public).
- **Workflows that call workflows** directly, with their inputs, and safer deployments
  (`nocode check --env`, a status "blocked: version missing").
- **Runs laid on the flowchart** of their workflow.
- **GitHub and GitLab through their API**: pull requests, webhooks, protected branches, history.
- **User accounts and roles**, needed before the tool can be exposed to the internet.
- **Environment variables** managed in the tool.
- **Data types** shared between applications.
- **Generated tests** for workflows, functions and modules, run from the editor.
- **Documentation**: project documentation on several pages, and the user guide inside the tool with
  help buttons.
- **A desktop application**, an **MCP connector** and an **AI assistant**.
- **A Discord bot** that posts the news of the repository.

## Ideas

These need a discussion before anything is built. Comments are welcome.

- **Add-ons and extensions**: new types of applications, new steps, presets, templates, ready-made
  modules, and custom step templates.
- **More application types**: Vite, Express, Next.js, discord.js, Flutter.
- **Secondary environments** that derive from a main one.
- **Internal applications** that are deployed but not exposed to the internet: how the tool reaches
  their admin API, and what the console shows for them.
- **A showcase website** with the latest documentation and examples, and a **public read-only demo**
  kept busy by scripts that simulate real activity.
- **Data**: import from another database or tool, search indexing, AI features (vectors, RAG).
- **Live preview**, a **mobile target**, and **error handlers and notifications** for workflows.

## Recently released

- Merge requests and promotions between environments, with conflicts and migrations.
- Actions on runs: cancel, pause, resume, retry from the failed step, relaunch.
- Statistics, performance and logs for each application.
- A visual editor on real TypeScript: flowchart, stack and code views of the same file.
- The tool in English and French, light and dark.
