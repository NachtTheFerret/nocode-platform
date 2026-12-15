# @repo/env

Shared t3-env pieces: the type `RuntimeEnv` and the `nodeEnv()` block (`NODE_ENV`). Each package
exports its own block as a function of `runtimeEnv` (`dbEnv()`, `loggerEnv()`…), so that tests can
pass their own values; each app composes them with `extends`.
