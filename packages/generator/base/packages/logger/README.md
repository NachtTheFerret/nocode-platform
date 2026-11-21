# @repo/logger

Configuration Pino partagée : `createLoggerOptions(level)`, qui laisse hors des logs les en-têtes
des requêtes et des réponses, et masque sur une erreur les champs `url` et `requestBody` (qu'y
mettent certains clients HTTP) et `client` (qu'y met pg) ; et le bloc `loggerEnv()` (`LOG_LEVEL`).
Utilisée par nestjs-pino dans les apps Nest.

Une requête figure dans les logs par son seul chemin, sans sa query ni son fragment, où peut se
trouver un e-mail ou un jeton : `/orders?email=…` devient `/orders`.

Le message d'une erreur n'est pas masqué. Celui de `httpRequest` (`@repo/workflow/runtime`) nomme
l'URL appelée : un jeton dans l'URL finit dans les logs.
