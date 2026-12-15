# @repo/logger

Shared Pino configuration: `createLoggerOptions(level)` (sensitive headers hidden) and the
`loggerEnv()` block (`LOG_LEVEL`). nestjs-pino uses it in the Nest apps.

A request appears in the logs by its path alone, without its query or its fragment, where an email
address or a token may be: `/orders?email=…` becomes `/orders`.
