# Nocode Platform

Build backends by drawing workflows, and keep real code.

[Discord](https://discord.gg/fVkY9T5tPs) · [User guide](docs/user/README.md) ·
[Installation](docs/user/installation.md) · [Roadmap](ROADMAP.md) ·
[Contributing](CONTRIBUTING.md)

![The editor, with a workflow drawn as a flowchart: it waits for a decision, then approves the order or refunds it](docs/images/editor-flowchart.png)

Nocode Platform is a self-hosted tool. You create a project in the browser, draw its durable
workflows, declare its tables and events, and watch its runs. Behind each screen there is a plain
TypeScript repository: NestJS, PostgreSQL and a small workflow engine that lives in your project.
You can open it in your own editor, change anything, host it anywhere, and stop using the tool
without losing your application.

> [!WARNING]
> The tool has no user accounts yet. Anyone who reaches its address can read your projects and
> commit to them. Keep it on your machine, behind a VPN, or behind an access proxy.

## What it does

- **Visual editor on real code.** A workflow is shown as a flowchart, a stack or its TypeScript. An
  edit made in one view changes the file, and code written by hand shows up in the others.
- **Durable workflows.** A run survives a crash or a restart, sleeps for days, waits for an event,
  retries a step and undoes what it did.
- **Git from the start.** Branches, drafts, commits, checks, merge requests and conflicts, with or
  without a remote on GitHub, GitLab, Gitea or Forgejo.
- **Environments.** Local on your machine, Dev built and run by the tool at each commit, Staging and
  Production wherever you host them.
- **A console for what runs.** Filter runs, read what each step worked on, retry, pause or cancel
  them, browse the database, follow logs and response times.
- **In English and French**, light and dark.

### The same workflow, as code

The flowchart above is this file. Change one, and the other follows.

![The same workflow in the code view of the editor, a TypeScript class](docs/images/editor-code.png)

### What a run did

Each step with its attempts and its duration. Here, the label needed three tries, then the run slept
and waited for the delivery.

![The timeline of a completed run: its steps, a sleep and a wait for an event](docs/images/run-timeline.png)

### How the workflows follow each other

Which event starts which workflow, drawn by the tool from the ones that run.

![The chains of workflows of a shop, from the checkout to the fulfilment, the review and the cancellation](docs/images/workflow-chains.png)

## Try it

You need Docker. The image holds everything, its database included:

```bash
git clone https://github.com/NachtTheFerret/nocode-platform.git
cd nocode-platform
docker build -t nocode .
docker run -d --name nocode --restart unless-stopped \
  -p 127.0.0.1:8080:80 -v nocode-data:/data nocode
```

Then open <http://localhost:8080>. To install it on a server, with a domain, HTTPS, updates and
backups, follow the [installation guide](docs/user/installation.md).

## Documentation

| For                           | Read                                  |
| ----------------------------- | ------------------------------------- |
| People who use the tool       | [User guide](docs/user/README.md)     |
| People who work on the tool   | [Developer guide](docs/dev/README.md) |
| People who want to contribute | [CONTRIBUTING.md](CONTRIBUTING.md)    |
| What comes next               | [ROADMAP.md](ROADMAP.md)              |
| Reporting a vulnerability     | [SECURITY.md](SECURITY.md)            |

## Community

Questions, ideas and bug reports are welcome on the [Discord server](https://discord.gg/fVkY9T5tPs).
You can also open an [issue](https://github.com/NachtTheFerret/nocode-platform/issues). Never post a
password, a token or an API key there.

## Status

The tool is young and changes often. Its database migrates itself at each start, so back it up
before an update. Support for GitLab, Gitea and Forgejo merge requests is written and tested against
fakes, not yet against real servers. What is being built and what comes next is in the
[roadmap](ROADMAP.md).

## Licence

The source code is public, but the tool is not open source. Under the
[PolyForm Internal Use License](LICENSE), you may use and modify it for free, for yourself or inside
your company. You may not redistribute it, modified or not, or offer it as a service, without the
author's agreement.

The projects you make with it are yours: the code it writes in them is under
[0BSD](packages/generator/GENERATED-CODE-LICENSE), without any obligation.
[LICENSING.md](LICENSING.md) says it in full.
