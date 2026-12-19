# Runs and monitoring

## Find a run

**Runs** lists the runs of an environment, live. Filter by workflow, status, version, period,
duration, error, input or step, and save a set of filters as a **view**. `j` and `k` go from one run
to the next, with its details beside the list.

| Status                        | Meaning                                            |
| ----------------------------- | -------------------------------------------------- |
| **Queued**                    | Waiting for a free process                         |
| **Running**                   | A step is running                                  |
| **Asleep**                    | Paused until a date                                |
| **Waiting for an event**      | Waiting for that event, or for its time to run out |
| **Paused**                    | Paused by someone                                  |
| **Blocked · version missing** | No application running has the code of its version |
| **Completed**                 | Ended, with its result                             |
| **Failed**                    | Ended on an error                                  |
| **Cancelled**                 | Stopped by someone                                 |

## Read a run

Its page gives a timeline of the steps, what each one worked on, its result, its attempts and its
error. The names that look like secrets (`password`, `token`, `apiKey`…) are masked in the inputs of
the steps. Other values are shown as they are: do not log what nobody should read.

When the application stops in the middle of a step, the step runs again at its next start. The page
says how many times, because an email or a payment may then have been sent twice. A step that stops or
freezes the application three times in a row fails, so that the application can answer again: correct
its code, then **Retry**. A deployment that stops the application does not count.

## Act on it

| Action       | Effect                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------ |
| **Cancel**   | Stops after the step in progress. Nothing is undone                                        |
| **Pause**    | Holds before the next step, until **Resume**                                               |
| **Retry**    | Takes up a failed run from the step that failed; the completed steps are not run again     |
| **Relaunch** | Starts a new run, with the same input: every step runs again, payments and emails included |

The page of a run keeps its attempts before each retry, and names the run it was relaunched from and
those relaunched from it.

On the page of a workflow, **Disable** stops new runs from starting. The runs in progress go on.

## Monitoring

**Monitoring** shows the runs over time, their durations, the slowest steps and the most frequent
errors. For each API, it adds the requests, the response times, the memory and the last logs. These
measurements are kept in memory by the application and start again with it. For a longer history,
[send them to an OpenTelemetry collector](your-code.md#logs-and-traces).

## The database

**Database** shows the tables and their rows. Rows can be added, changed and deleted, one by one or in bulk. There is no undo.

A protected environment is read-only here. Elsewhere, an API running in production only accepts
writes with `ADMIN_DATA_WRITES=on` in its environment.
