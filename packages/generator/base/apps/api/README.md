# @repo/api

L'API du projet, en NestJS sur Express, construite par le CLI Nest avec Rspack. C'est la seule
application qui écrit en base (rôle `app_rw`).

- Chaque module du projet a son dossier dans `src/` : son contrôleur, ses événements et ses
  workflows dans `workflows/`. Ce qui n'a pas de module est à la racine.
- `/health` vérifie Postgres et Valkey ; `/docs` affiche la documentation OpenAPI.
- Au démarrage, l'API applique les migrations en attente, puis démarre le moteur de workflows.

Commandes : `pnpm turbo run dev --filter=@repo/api`, et `pnpm turbo run openapi --filter=@repo/api`,
qui écrit `openapi.json`.
