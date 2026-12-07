# {{APP_NAME}}

Une API du projet, en NestJS. Ses workflows, ses fonctions et ses événements sont des fichiers
TypeScript reconnus à leur suffixe (`.workflow.ts`, `.function.ts`, `.event.ts`), dans les modules
de `src/` qui les fournissent ; les tables sont dans `packages/db`. Les API du projet partagent la
base, et chacune fait tourner ses propres workflows.

Pour la lancer, après `pnpm bootstrap` (voir le README du projet) :

```bash
pnpm turbo run dev --filter={{APP_NAME}}
```

Elle écoute sur le `PORT` de son `.env`. Au démarrage, elle applique les migrations en attente,
puis démarre le moteur de workflows. `/health` vérifie Postgres et Valkey ; `/docs` affiche sa
documentation OpenAPI, que `pnpm turbo run openapi --filter={{APP_NAME}}` écrit dans
`openapi.json`.

`/admin/v1` est l'API d'administration que lit l'outil no-code, derrière la clé `ADMIN_API_KEY` du
`.env` : ses routes sont décrites dans `/docs`, sous « admin ».
