# @repo/queue

BullMQ queues on Valkey. The workflow engine wakes its runs through them, with one queue per
application (`wf-wake-<id>`); the runs themselves are in Postgres.

- `createConnection(url, logger)`: an ioredis connection suited to BullMQ, which tells the `logger`
  when Valkey goes down and when it comes back (one line each time, not one per reconnection).
  `pingConnection` and `closeConnection` do not wait when Valkey does not respond.
- `defineJob(name, schema)`: a kind of job, in a queue of the same name, without `:` (a worker takes
  every job of its queue). `createQueue(connection)` gives that queue and its `add`, which keeps the
  data in Valkey as the schema returns it, in JSON: without the unknown keys, and with default values
  fixed for all the attempts. The worker reads it again: the schema must return what it returned
  before, unchanged (a `z.date()`, or a transformation that changes the value again, is refused by
  `add`; `z.coerce.date()` and `.trim()` pass). `add` fails at once if Valkey does not respond.
  `createWorker` validates the data again on receipt, and fails a job it cannot read at once, with no
  other attempt. Five attempts; a finished job is forgotten, a failed one stays for a week.
  A queue or a worker relays the errors of its connection: give it an `error` listener.
- A bundled app that uses this package also declares `bullmq` and `ioredis`.
