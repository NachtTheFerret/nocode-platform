# @repo/logger

Shared Pino configuration: `createLoggerOptions(level)`, which keeps the headers of requests and
responses out of the logs, and hides the fields `url` and `requestBody` (set by some HTTP clients)
and `client` (set by pg) of an error; and the `loggerEnv()` block (`LOG_LEVEL`). nestjs-pino uses it
in the Nest apps.

A request appears in the logs by its path alone, without its query or its fragment, where an email
address or a token may be: `/orders?email=…` becomes `/orders`.

The message of an error is not hidden. The one of `httpRequest` (`@repo/workflow/runtime`) names the
URL called: a token in the URL ends up in the logs.
