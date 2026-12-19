# Projects and repositories

A project is one git repository. The tool keeps its own copy of it, with or without a remote.

## Applications

Each folder of `apps/` is an application. An **API** runs NestJS and the workflow engine, or
FastAPI; a **website** is built with Vite. A project holds 12 at most.

Add an API from the project page: it goes into your changes, as drafts, and exists once committed.
Choose its model: **NestJS**, with workflows, events and tables, or **FastAPI**, in Python, with its
health, its admin API and its logs, which reads the tables of the project through SQLAlchemy.
Workflows and events stay in the NestJS APIs.
The page of each application names its framework, as its code says it; a FastAPI one has no tab
Workflows.
Committed on the branch of Dev, it runs there at once, before any merge. Deleted on that branch, it
stops there, and stays in the project as long as the default branch has it.

To take an application away:

1. In **Project settings › General**, choose **Remove…** on its line. The deletion of its folder goes
   into the changes of the branch of Dev.
2. Commit it in the editor, then merge it into the default branch.
3. Back in the settings, **Delete…** then makes the tool forget its addresses and its keys.

The tool also finds the applications that you add to the repository yourself. It reads them on the
default branch and on the branch of Dev. When it does not recognise a folder, it says why in the
project settings.

## With or without a remote

Without a remote, the code lives only in the tool: [back up its volume](installation.md#back-up),
or download the code from **Project settings › Repository**.

To link a remote, create an empty repository at your host, and a token that can read and push. Give
both in the settings. The address is `https`, without credentials: the token is encrypted and never
shown again. To use merge requests, the token must also be able to read, open and merge them.

You can also start a project from an existing repository, made by the tool or written by hand with
its [conventions](your-code.md#conventions).

## Branches

| Branch    | Followed by   | Where its changes come from |
| --------- | ------------- | --------------------------- |
| `dev`     | Local and Dev | Your commits                |
| `staging` | Staging       | A promotion of `dev`        |
| `main`    | Production    | A promotion of `staging`    |

This is the default. Change the branch of an environment in its settings. The branch of a
**protected** environment is read-only in the editor.

## Merge requests

A merge request brings a branch into another. The **Merge requests** page lists them in a table. Filter
it by state, by target branch, or by words of the title, the branches or the author; the address keeps
the filters, so you can share them.

Before you merge, its page shows the commits, the
files, the checks, and the migrations, which it tries on an empty database. Conflicts can be settled
there. The page refreshes on its own when a branch changes.

The merge waits while the tool writes the migration of the last commit, and the page says so. When
that migration could not be written, because the tool needs to know whether a column was renamed for
example, the page says so and leads to the question, in the editor. The merge is then refused into
the branch of a protected environment. Into another branch it stays possible, and the question
follows the code there. A branch made from this one has the question too: answer it there, or merge
the branch where you answered it. Once the migration is on a branch, however it came, its question
goes.

The window of the merge says what it may do to the rows already there, and names each application it
removes from the target: without its `package.json`, the tool no longer builds nor deploys it.

A **promotion** is a merge request from the branch of one environment to that of the next. It
deploys nothing by itself: your hosting does, as it follows the branch.

When the project has a remote at GitHub, GitLab, Gitea or Forgejo, the requests are those of the
host. Reviews and comments stay there.

## Updating the code of the tool

A project holds its own copy of the workflow engine and of the admin API. When the tool brings a new
version of them, **Project settings › Repository** offers the update. It comes as a merge request,
and keeps what you changed.
