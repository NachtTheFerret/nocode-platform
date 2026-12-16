# 0029. Merge requests and promotions

Date: 15 December 2026. Status: accepted on 15 December 2026 ("Yes, accepted").

The owner chose, for J42 of the gardening test of 13 December, an action that promotes `dev` to
`staging` then to `main` in the tool (option a). The request went further: "a whole system of merge,
PR, etc. that mirrors git if there is one". The basis described here was presented to the owner on
14 December, and accepted ("okok"). Its two open questions were answered on 15 December: the hosts
other than GitHub, and the way of merging (see "Questions settled"). This ADR sets the whole before
building. The owner accepted it as written on 15 December.

## Context

Each project has four fixed environments (ADR 0020, batch 2 G6):

| Environment | Default branch                       | Protected |
| ----------- | ------------------------------------ | --------- |
| Local       | `dev`                                | no        |
| Dev         | `dev`                                | no        |
| Staging     | `staging`                            | yes       |
| Production  | `main` (J7: the main branch entered) | yes       |

A protected branch opens read only in the editor. The test of 13 December (J42) showed it:

- **Nothing moves a protected branch forward.** `staging` and `main` stay at the commit of their
  creation.
- **With a remote repository,** the developer merges at their host. The tool then fetches the
  branch.
- **Without a remote repository,** the code only lives on the execution server. No action takes the
  code of `dev` to Staging or Production.
- **A missing environment branch** (`staging`, in a project that only has `dev` and `main`) is
  reported nowhere.

The remote repository of a project is an https address and a token, at any host. The tool does not
know which: it only fetches and pushes.

## Decision

### A single notion: the merge request

A merge request brings a source branch into a target branch. It is open, then merged or closed. A
promotion is a merge request from the branch of one environment to that of the next: `dev` to
`staging`, then `staging` to `main`. It has its own button, on the dashboard of Staging and
Production: "Promote `dev` to Staging". This button opens the request already filled in.

Each request shows what will change, before any merge:

- **The commits that go:** those of the source that are not in the target.
- **The files changed**, with their diff from the common ancestor, read in the editor.
- **The migrations** the target does not have yet. Those that delete or change a type are flagged,
  with the warnings the executor already gives at commit (#260).
- **The checks of the source**, those of the bar of the editor (#207).

### The way of merging: fast-forward, otherwise a merge commit

The same rule holds everywhere, whether the tool merges itself or asks a host to:

- **Fast-forward** when the target is an ancestor of the source: the target takes the commit of the
  source, without a new commit.
- **Otherwise, a merge commit**, whose parents are the target and the source.
- **Never a squash or a rebase.** Both rewrite the commits: on a promotion, `staging` would receive
  copies of the commits of `dev`, not the commits themselves. Git would no longer know that they are
  there: the next promotion would show all the old commits again, and could report conflicts on
  identical code. The fast-forward and the merge commit keep the same commits on the three branches.

At a host, the rule takes the form it allows:

- **The fast-forward** goes through the method of the host when it has one. Otherwise, the tool
  pushes the target branch at the commit of the source, without forcing, and the host sees that the
  request is merged. This is the case of GitHub: its "Rebase and merge" always creates the commits
  again, even when a fast-forward would be enough.
- **The rules of the host also apply to this push.** If they refuse it, for example a protected
  branch that requires a request, the tool merges through a merge commit of the host.
- **A host that forbids merge commits,** when the fast-forward is impossible (GitLab set to
  "fast-forward only", GitHub limited to squash and rebase): the tool does not get around it. It
  shows the refusal and what must be changed at the host.
- **The detail of each API** (method of fast-forward, request seen as merged after a push) is
  checked when its mirror is built.

Grouping the commits of a working branch into one, when merging it into `dev`, may come later as an
option. Never towards the branch of an environment.

### When the tool merges itself

Without a remote repository, or with a git server without an interface (see below), the tool holds
the requests. They are kept in a table of the tool, `merge_requests`: project, number in the
project, title, source, target, state, author, dates, and the commit of the merge.

The executor merges without checking out the files, in the bare repository:

- **The fast-forward** moves the target branch.
- **The merge commit**: `git merge-tree --write-tree` computes the merged tree, and
  `git commit-tree` writes the commit with its two parents. Its author is the person who merges.
- **A conflict refuses the merge.** The tool names the files concerned and writes nothing. It is
  settled on the source, in the tool or elsewhere, and the request updates by itself.
- **The target only moves forward if it has not moved** (`update-ref` with its old value). Two
  simultaneous merges do not step on each other: the second is refused and reads the request again.
- **A missing target is created** at the commit of the source. A first promotion to `staging` thus
  makes the branch that was missing.

### Settling a conflict

Added on 15 December 2026 (K27 of the third gardening test, the owner's choice). The conflicts of an
open request are settled in the tool, file by file: keep the source, keep the target, or write the
text from the two versions put together.

- **The commit goes on the source**, not on the target: a merge commit of the target into the
  source, as a developer would do on their machine. The request then moves forward without a new
  commit, its checks pass before the merge, and the target only moves through the request.
- **All the files at once.** A file left in conflict, or that keeps the marks of git, has everything
  refused: the branch never has a conflict half settled.
- **Not on the branch of a protected environment,** which only receives its changes through a
  request. From `staging` to `main`, one starts from a branch made from `staging`.
- **A conflict of a single file.** A folder in place of a file, or a file renamed on both sides,
  gives several paths for one conflict: the tool says so, and does not settle it.

### Checking the migrations before merging

Added on 15 December 2026 (K29 of the third gardening test, the owner's choice). Two branches that
add the same column merge without a conflict: each has its migration, in its folder. The first
deployment discovered the failure. The executor now replays the migrations the merge would leave:

- **On an empty and temporary database** of the Postgres of Dev (`DEV_DATABASE_URL`), with a role
  made for it, which reaches no other database. Both are deleted afterwards.
- **In the order of a deployment:** the migrations of the target, then the new ones, in a single
  transaction like drizzle. Then in the order of a new database, that of the names, if it is
  different.
- **A warning, never a refusal,** for a migration that fails. The page names the migration that fails and what Postgres says,
  and "Merge" recalls it. Without a Postgres for Dev, it says that nothing is checked.
- **The tables are empty:** what a migration would do to the rows already there is still said by the
  warnings of the commit.

### A missing migration

Added on 16 December 2026 (N1 of the sixth gardening test, the owner's choice). The replay runs the
migrations there are, and all of them passed: the one the tool could not write was not among them.
The code went to Staging, where it would have read a column that does not exist. The comparison of
two branches now says the migration the source lacks, by the rule that already held Dev:

- **While the tool writes it, the merge waits,** whatever the target: it lasts a few seconds.
- **When it could not be written, the merge into the branch of a protected environment is refused.**
  So is making that branch from the source, as a first promotion does at a host. The page leads to
  the editor, where the question is asked.
- **Into another branch, it is a warning,** on the page and in the confirmation. The tool then tries
  to write the migration on the target: the question moves there, holds Dev, and the next promotion.
- **There is always a way out:** answer, or add the migration by hand. Once one more migration is on
  the source, nothing is refused.
- **A branch made from one that lacks it lacks it too** (O1 of the seventh gardening test). The tool
  gives it the question of the first: answered on either, or taken from the other by a merge. Not
  one made while the tool writes a migration that it then can write, nor one made outside the tool.
- **The refusal is that of the tool.** A request merged on the site of the host does not pass
  through it.

### Deleting a branch

Added on 15 December 2026 (K32 of the third gardening test, the owner's choice). A merged working
branch stayed in the lists, and nothing in the tool deleted it. Its deletion is offered on the page
of the request that merged it, and in Settings → Repository:

- **Never the branch of an environment,** nor the default branch, nor one that an open request uses.
- **On the remote repository too, and there first.** It is the reference: a branch deleted only in
  the tool would come back at the next fetch. It is deleted there only if it is at the commit that
  was read (`--force-with-lease`).
- **What would be lost is said beforehand.** When another branch has all its commits, a confirmation
  is enough. Otherwise, the tool lists the commits it alone has, and asks to type its name.
- **Its drafts stay,** like those of any branch that has disappeared (ADR 0019).

### With a host: real requests, mirrored

The tool mirrors the requests of these hosts, each with its API:

| Host                                              | Its requests   |
| ------------------------------------------------- | -------------- |
| GitHub, github.com or GitHub Enterprise           | pull requests  |
| GitLab, gitlab.com or self-hosted                 | merge requests |
| Gitea and Forgejo, self-hosted                    | pull requests  |
| Git server without an interface (https and token) | none           |

Bitbucket and the others will come on demand.

**The type of the host** is deduced from the address when it says so (github.com, gitlab.com).
Otherwise, the API of the tool queries the address, with the token, to recognise it. It shows in
Settings → Repository, "Host: GitLab (recognised)", and is corrected by hand. A host the tool does
not recognise is treated as a git server without an interface. Its branch protections then apply to
the push: if they require a request, the push is refused, and the tool says so.

With a host that has requests, it remains the only reference. The tool keeps nothing that could
diverge from it:

- **Opening** creates the request at the host.
- **The list and each request are read again at the host** each time the page opens: state, commits,
  files, possibility of merging. There is no webhook, because the tool is not always reachable from
  the host. The requests opened directly there show in it too.
- **"Merge" goes through the host,** following the way of merging described above. Its protection
  rules and its checks apply, and its refusal is shown as is. The tool then fetches the target
  branch.
- **The token of the repository** must be able to open and merge requests. The text of the field
  says which right to give at the chosen host. A token that cannot is reported at the first request,
  without breaking anything else.
- **The calls to the host go out from the API of the tool**, which keeps the sealed token. The
  executor only does git. A self-hosted host must be reachable from the server of the tool, as for
  pushing.
- **The reviews, the line-by-line comments and the approvals** stay at the host. A link "Open on
  GitLab" (or GitHub, Gitea, Forgejo) leads to them. Mirroring comments in both directions is
  fragile, and the host already does them.

With a git server without an interface, the tool merges itself, as without a remote repository, then
pushes the target branch. The push is never forced: if the branch has moved on the server, or if a
hook refuses it, the tool shows the refusal, fetches the branch, and the request updates.

### The safeguards

- **`staging` and `main` stay read only** in the editor. Only a merge moves them forward.
- **Merging into the branch of a protected environment** asks for its name, like the actions on its
  runs (ADR 0028). Merging into another branch asks for a simple confirmation.
- **The destructive migrations** of the request are recalled in the confirmation.
- **A promotion deploys nothing.** It moves a branch forward. Staging and Production are still
  deployed by the developer (ADR 0020). The dashboard of an environment that is not deployed will
  say how to do it, in separate work.

### In the console

- **A "Merge requests" page** in the project, under "Project overview": the open requests first,
  then the merged and the closed ones.
- **One page per request:** its four tabs (commits, files, migrations, checks), "Merge" and "Close".
- **A merged request keeps its tabs**, except the checks: the tool notes the commits where its two
  branches were, and reads there what it brought. That of a host is read at the host.
- **The promotion button** on the dashboard of Staging and Production.
- **Settings → Repository** says the host, and its table "Branches of the environments" reports a
  missing branch: "missing: created at the first promotion".

## Order of construction

1. **The executor** compares two branches (commits, files, migrations) and merges: fast-forward,
   merge commit, conflict, missing target, push to a git server without an interface.
2. **The API** adds the `merge_requests` table and its routes, and recognises the host of a
   repository. The requests serve the projects without a remote repository and those of a git server
   without an interface.
3. **The console** adds the list, the page of a request, the promotion buttons, the host and the
   missing branch in the settings.
4. **The mirror of GitHub.**
5. **The mirror of GitLab.**
6. **The mirror of Gitea and Forgejo.**

Each stage makes its PR and can be used on its own. As long as the mirror of its host does not
exist, a request is not offered in a project linked to that host: the tool refers to the host. It
does not merge itself in its place: the merge would be done outside the requests and the reviews of
the host.

## Questions settled

The owner answered on 15 December:

- **The other hosts:** "Yes, hosts other than github can be used, gitlab, selfhosted, etc...". Hence
  the table of the hosts, the type recognised in the settings, and the git server without an
  interface treated like a project without a remote repository, then pushed.
- **The way of merging:** the fast-forward, otherwise a merge commit, never a squash or a rebase.
  The owner had it written as proposed ("Yes, write them").

## Consequences

- The `merge_requests` table is the first data of the tool about the code itself, drafts aside. It
  only keeps the requests of the projects without a remote repository, or linked to a git server
  without an interface.
- The `repositories` table keeps the host of each repository, recognised or chosen.
- The image of the tool needs git 2.38 or later, for `merge-tree --write-tree`. Debian 13 provides a
  later version.
- The token of a repository at a host needs one more right. An existing token keeps serving to push
  and fetch, but it cannot open a request until it is replaced.
- The protection of an environment branch takes its full meaning: without a remote repository, the
  merge request is the only way to Staging and Production.
- Each host added is one more mirror to maintain, and its API may change: a broken mirror must
  prevent neither fetching nor pushing.
