# 0030. Updating the code of the tool in a project

Date: 15 December 2026. Status: accepted on 15 December 2026 ("Yes, all six", on point K2 of the
third gardening test). Partly goes back on ADR 0019, which said "no more regeneration".

## Context

The tool writes part of the code of a project: the engine of the workflows, the admin API, the
module of the events, the configuration of pnpm, Turborepo and TypeScript. It writes it once, in the
starting monorepo and with each added application.

This code then evolves in the tool, and the project does not receive it. The test showed it (K2): a
project made a week earlier had neither the actions on runs nor the adding of rows in batch, and the
console told it to "generate the project again", which nothing in the tool did.

ADR 0019 removed the regeneration for a good reason: the git repository is the reference, and a
generation must not write over what the developers have done in it. That reason still holds.

## Decision

**Project settings → Repository → "Update the code of the tool"** brings to the project what the
tool writes today, through a merge request that the developer reads again. Nothing changes on their
branches before they merge it.

### Three versions, and a merge by git

- **The base** is the last commit of the tool in the history of the branch: that of the starting
  monorepo, or of an update. It is recognised by its author and its subject. Nothing is kept in the
  database of the tool: the repository is enough, even cloned elsewhere then linked again.
- **What the tool writes today** is a commit put on that base, with the applications of the project,
  their names and their ports.
- **The head of the branch** is what the project has made of it.

`git merge-tree` merges the three. The result is a single merge commit, on a separate branch
(`mise-a-jour-outil`, then `-2`…), with its merge request (ADR 0029): its checks, its migrations and
its warnings are those of any request. The commit of the tool is the second parent: the next update
starts from it.

### What both have changed

A file changed by the project and by the tool in the same place is settled before opening the
request, in the same dialog as the conflicts of a request (K27): keep one's own version, that of the
tool, or write the text.

### What is not touched

- **The code of the project**: workflows, events, tables, modules. The tool only compares what it
  writes.
- **A deleted file or application** stays deleted, unless the tool has changed the file since: it is
  then a conflict, to settle.
- **A repository the tool did not write**: the tool says so, and offers nothing. It would not know
  what comes from it.

## Consequences

- **The lockfile** (`pnpm-lock.yaml`) follows the packages: as after any commit of the tool that
  changes a `package.json`, the executor makes it again on the branch of the update and commits it,
  before its checks.
- **A migration** of the tables of the engine is written, as after any commit that changes a table.
- **An application added after the last update** has no base of its own. It is deduced from an
  application that was there: two changes of the tool to the same lines may give a false conflict,
  settled like a real one.
- **A squash at the host** loses the commit of the tool: the next update starts from the previous
  one, and may bring back conflicts already settled. The tool never squashes (ADR 0029).
- **The name of the monorepo** stays the one it received, even if the project was renamed.
- The `generate` command and its three-way merge, by a definition in JSON, do not change: they serve
  the checks of the generator.

## Set aside

- **Writing to the branch without a request:** a change of the engine is read again and checked.
- **An automatic update at each version of the tool:** the developer chooses when.
- **Keeping the base in the tool** (`generation.json`): it would be lost with a repository linked
  elsewhere, and could diverge from the code.
- **Publishing the engine as an npm package:** the code of the project lives without the tool (ADR
  0019), and it is read and changed in place.
