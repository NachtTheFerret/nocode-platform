# Your first project

This page makes a project, adds a workflow to it and runs it. The tool must be
[installed](installation.md).

## 1. Create the project

1. On the home page, choose **New project** and give it a name.
2. Keep **Start from scratch**. The tool writes a starter repository on its own server. You can link
   it to GitHub or another host now, or later in the project settings.
3. Keep the first application: an API.
4. Choose **Create the project**.

The first start installs the packages, writes the first database migration and reads the project. It
can take a few minutes. The editor opens when it is done.

You now have a `main` branch, a `dev` branch where you work, and two environments that follow `dev`:
Local, on your machine, and Dev, which the tool runs.

## 2. Add a workflow

1. In the explorer, go to `apps/api/src`, right-click the folder and choose **New workflow**.
2. Name it, choose **HTTP request** as its trigger, with the method `POST` and a path such as
   `/hello`.
3. Choose **Create**. The workflow opens as a flowchart.
4. Use a **+** on the flowchart to add a part: a code step, a condition, a sleep, an HTTP call…
   Select a part to change it in the drawer.

Switch to **Stack** or **Code** whenever you like: the three show the same file.

## 3. Commit

Everything so far is a draft. Open **Changes**, read the differences, write a message and commit.
The tool checks the types, the lint and the build, writes a migration if you changed a table, then
deploys Dev again.

## 4. Run it

Choose **Test** at the top of the editor, then Dev. Pick your workflow, fill in the request and
send it. The answer shows under the request.

A workflow that responds in the request leaves no run. To see a durable run, create a workflow
started by an **event**, then emit that event from the test mode: the run shows step by step, and
you can move time forward instead of waiting for a sleep.

## Next

- [The editor](editor.md)
- [Workflows](workflows.md)
- [Put it in production](environments.md#staging-and-production)
