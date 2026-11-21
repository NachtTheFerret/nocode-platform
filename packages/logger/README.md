# @repo/logger

Configuration Pino partagée : `createLoggerOptions(level)` (en-têtes sensibles masqués) et le
bloc `loggerEnv()` (`LOG_LEVEL`). Utilisée par nestjs-pino dans les apps Nest.

Une requête figure dans les logs par son seul chemin, sans sa query ni son fragment, où peut se
trouver un e-mail ou un jeton : `/orders?email=…` devient `/orders`.
