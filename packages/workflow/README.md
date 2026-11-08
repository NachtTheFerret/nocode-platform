# @repo/workflow

Moteur d'exécution durable des workflows : voir `docs/nocode/conception.md`. Réservé à Node.

- `src/tables/` : les six tables du schéma Postgres `wf`, une par fichier. `@repo/db` les exporte
  pour drizzle-kit : leurs migrations sont dans `packages/db/migrations`, avec celles de l'app
  (ADR 0005). Ce package ne dépend pas de `@repo/db`, qui dépend de lui.
- Les noms exportés portent le préfixe `wf` (`wfRuns`, `wfSteps`…), pour laisser libres aux
  tables du projet des noms comme `events` ou `steps`.

Une app bundlée par Rspack déclare aussi les dépendances externes de ce package (voir
`docs/decisions/0004-dependances-des-apps-bundlees.md`).
