A durable run can last for days: it sleeps, waits for an event, resumes. Meanwhile, the code of its workflow may change. The version of a workflow says which code its runs move forward with.

# A run keeps its version

Each run starts on the current version of its workflow and keeps it to the end. A run of v3 goes on with the code of v3, even once v4 is in place: the steps it has completed are not run again, and those left are the ones it expected.

# When a change needs a new version

A change is **compatible** if it does not disturb the runs in progress: adding steps at the end, changing a setting. It stays in the same version.

It is **breaking** if it removes, moves or replaces a step, adds a step inside a block, or changes what a step does, the condition of an “if”, what a loop goes through, or the trigger. The runs started before would no longer find their steps: a new version is needed.

A workflow started by an HTTP request never has a run in progress: its version does not change.

# What the tool does

- **At the commit**, the window of the changes announces the new versions and why. The old code is kept in `<workflow>.v<N>.workflow.ts`, beside the workflow, and the new one takes the next number.
- **For code written outside the tool**, a breaking change without a new version is an error of the Problems panel, with “Create version N”.
- **On the page of a workflow**, “v4 · abc1234” gives its current version and the commit that created it. The Versions tab says, for each one, why it exists, its commit, its state and its unfinished runs.

# The states of a version

- **Current**: new runs take it.
- **Draining**: an old version whose code is still kept, for the runs that use it.
- **Retired**: no running process has its code any more.

Once no unfinished run uses an old version, in any environment, the Problems panel offers to **remove** it: the deletion of its file joins the changes, to commit.

# A blocked run

If the code of its version is no longer in any running instance, a run is **blocked · version missing**. It starts again by itself as soon as that code is back. On its page, “Restore the code of vN” finds it in the history of the branch and puts it back as drafts; you can also cancel the run.
