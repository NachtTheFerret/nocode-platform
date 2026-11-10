# {{APP_NAME}}

Une API du projet, en NestJS sur Express, construite par le CLI Nest avec Rspack. Les API du projet
partagent la base (rôle `app_rw`) ; chacune sert ses modules et exécute leurs workflows.

- Chaque module du projet a son dossier dans `src/` : son contrôleur, ses événements et ses
  workflows dans `workflows/`. Ce qui n'a pas de module est à la racine.
- `/health` vérifie Postgres et Valkey ; `/docs` affiche la documentation OpenAPI.
- Au démarrage, l'API applique les migrations en attente, une API à la fois, puis démarre le moteur
  de workflows, qui ne prend que les runs de ses workflows.

Commandes : `pnpm turbo run dev --filter={{APP_NAME}}`, et
`pnpm turbo run openapi --filter={{APP_NAME}}`, qui écrit `openapi.json`.
