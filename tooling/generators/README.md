# @repo/generators

Générateurs `turbo gen`, définis dans `turbo/generators/config.ts` avec des modèles
Handlebars :

- `package` : package Just-in-Time dans `packages/`, pour Node ou universel.
- `nest-app` : app NestJS dans `apps/` (Rspack, Vitest, env, Pino, `/health`, Dockerfile).
- `vite-app` : SPA React dans `apps/` (TanStack Router et Query, Tailwind, Browser Mode,
  Caddy).

Exemple : `pnpm turbo gen nest-app`, ou sans questions :
`pnpm turbo gen nest-app --args mon-service 3002`, puis `pnpm install` et `pnpm bootstrap`
(qui écrit le `.env` d'une app qui en a un).

La config ne doit importer aucune dépendance ESM (limite de `turbo gen`) : seulement des types.
Les modèles sont exclus d'oxfmt, qui les prendrait pour du HTML Handlebars.
