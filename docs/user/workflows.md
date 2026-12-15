# Workflows

A workflow is started by an **HTTP request** or by an **event**.

|                   | HTTP request                 | Event                            |
| ----------------- | ---------------------------- | -------------------------------- |
| Who waits         | The caller, for the response | Nobody                           |
| Recorded as a run | No                           | Yes, step by step                |
| After a crash     | The request fails            | The run resumes where it stopped |
| Sleep, wait       | Not available                | Available                        |

For long work started by a request, let the request emit an event, and respond at once.

## Parts

| Part                             | What it does                                                       |
| -------------------------------- | ------------------------------------------------------------------ |
| **Code step**                    | Runs your code, and records its result                             |
| **HTTP call**                    | Calls another service                                              |
| Database steps                   | Read, insert, update or delete rows                                |
| **Function**                     | Uses a function shared by several workflows                        |
| **If**, **For each**, **Repeat** | Choose and loop                                                    |
| **Sleep**                        | Pauses the run, for minutes or for months, without using a process |
| **Wait**                         | Waits for an event, for a limited time                             |
| **Emit**                         | Emits an event                                                     |
| **Try**, **Fail**, **Return**    | Handle a failure, refuse, or end with a value                      |
| **Transaction**                  | Several writes to the database: all of them, or none               |
| **Group**, **Undo**              | Undo the completed steps of a group, or of the whole run           |

## Rules that matter

1. **Put every effect in a step.** After a crash, the code outside the steps runs again. Reading the
   clock, drawing a random number and calling a service belong in a step.
2. **A step may run twice.** If the process stops after the effect and before the record, the step
   starts again. Give the service the idempotency key of the step (`stepInfo().idempotencyKey`), or
   make the step transactional when it only writes to your database.
3. **Choose what to do on failure.** A step has a number of attempts and a delay that doubles each
   time. After the last one, the failure goes up to the workflow, unless the step says to continue.
4. **One at a time.** When a workflow reads a row, decides, then writes it, two runs at once can
   decide on the same value. Set it to run one at a time, for all or by a field of its input. The
   Problems panel warns you when it recognises this case.

## Undo

A step can have another that undoes it: refund for charge, cancel for book. When a later step fails,
**Undo** calls them from the last to the first.

## Versions

A durable run keeps the code it started with. Adding a step at the end does not disturb the runs in
progress. Removing or moving a step does: the workflow then gets a new version.

The tool does it at the commit: the old code is kept beside the workflow, in
`<workflow>.v<N>.workflow.ts`, for the runs that still need it. Once no environment has any left,
the Problems panel offers to remove it. **Help › Versions** in the console says more.

You do not need to write the number yourself. If you do, the commit window says how many runs still
use the old version, and **Keep the old code** writes it beside the workflow, in the same commit.
Without it, these runs are blocked until you restore that code.
