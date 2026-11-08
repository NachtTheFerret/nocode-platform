# 0005 — Migrations de la base

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Seule l'API écrit en base (rôle `app_rw`). Il faut appliquer les migrations en production, en
développement et avant les tests qui utilisent la base, lancés en parallèle par turbo.

## Décision

- Les migrations sont générées par drizzle-kit (`pnpm --filter @repo/db db:generate`) et
  versionnées dans `packages/db/migrations`.
- L'API applique les migrations en attente à son démarrage. Le build copie le dossier à côté
  du bundle.
- Les tests ont leur base, celle de dev suffixée `_test` (`app_test`) : ils y écrivent sans
  toucher aux données du développeur. `@repo/vitest-config` y renvoie les `DATABASE_URL*`,
  l'image Postgres de dev la crée (`APP_TEST_DB`), et `pnpm bootstrap` aussi sur un volume
  plus ancien.
- Pour les tests, une tâche turbo `@repo/db#db:migrate:test`, jamais mise en cache, migre
  cette base avant les tests de `db` et de l'API. Les tests ne migrent pas eux-mêmes : deux
  suites qui migrent une base vierge en même temps entreraient en conflit.

## Conséquences

- Pas d'étape de migration séparée à orchestrer au déploiement.
- Avec plusieurs instances de l'API, elles démarreraient la migration en même temps : à revoir
  le jour où l'API passe à l'échelle horizontalement.
