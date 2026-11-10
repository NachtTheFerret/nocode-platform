# {{APP_NAME}}

Une API du projet, en NestJS sur Express, construite par le CLI Nest avec Rspack. Les API du projet
partagent la base (rôle `app_rw`) ; chacune sert ses modules et exécute leurs workflows.

- Chaque module que sert l'API a son dossier dans `src/`, un sous-module dans celui de son parent :
  son module Nest et son contrôleur, ses événements dans `events/`, ses workflows dans
  `workflows/` et ses blocs, écrits à la main, dans `blocks/`. Ce qui n'a pas de module est à la
  racine de `src/`. Ce que plusieurs API utilisent d'un module (événements, blocs) est dans son
  package : `packages/<module>`, `packages/orders-shipping` pour le sous-module
  `orders/shipping`, `packages/shared` pour ce qui n'a pas de module.
- `/health` vérifie Postgres et Valkey ; `/docs` affiche la documentation OpenAPI.
- Au démarrage, l'API applique les migrations en attente, une API à la fois, puis démarre le moteur
  de workflows, qui ne prend que les runs de ses workflows.

Commandes : `pnpm turbo run dev --filter={{APP_NAME}}`, et
`pnpm turbo run openapi --filter={{APP_NAME}}`, qui écrit `openapi.json`.
