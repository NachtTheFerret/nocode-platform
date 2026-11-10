# @repo/queue

Files BullMQ sur Valkey. Le moteur de workflows y réveille ses runs, une file par application
(`wf-wake-<id>`) ; les runs eux-mêmes sont dans Postgres.

- `createConnection(url, logger)` : connexion ioredis adaptée à BullMQ, qui dit au `logger`
  quand Valkey tombe et quand il revient (une ligne chaque fois, pas une par reconnexion).
  `pingConnection` et `closeConnection` n'attendent pas quand Valkey ne répond pas.
- `defineJob(nom, schéma)` : une sorte de job, dans une file à son nom, sans `:` (un worker prend
  tous les jobs de sa file). `createQueue(connexion)` donne cette file et son `add`, qui garde
  dans Valkey les données telles que le schéma les rend, en JSON : sans les clés inconnues, avec
  des valeurs par défaut fixées pour toutes les tentatives. Le worker les relit : le schéma doit
  rendre tel quel ce qu'il a rendu (un `z.date()`, ou une transformation qui change encore la
  valeur, est refusé dès `add` ; `z.coerce.date()` et `.trim()` passent). `add` échoue tout de suite si Valkey ne répond pas. `createWorker` les
  valide de nouveau à la réception, et fait échouer aussitôt, sans autre tentative, un job qu'il
  ne peut pas lire. Cinq tentatives ; un job fini est oublié, un job échoué reste une semaine.
  Une file ou un worker relaie les erreurs de sa connexion : lui poser un écouteur `error`.
- Une app bundlée qui utilise ce package déclare aussi `bullmq` et `ioredis`.
