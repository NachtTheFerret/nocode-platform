# {{PROJECT_TITLE}}

Un monorepo TypeScript : une API NestJS sur PostgreSQL, avec ses workflows durables.

## Démarrer

Il faut Node 26, pnpm 12 et Docker.

```bash
pnpm install
pnpm bootstrap
pnpm turbo run dev
```

`pnpm bootstrap` écrit les fichiers `.env`, avec des mots de passe à eux, démarre Postgres et
Valkey dans Docker et applique les migrations. Relancé, il garde ce qui existe.

## Vérifier

```bash
pnpm format:check
pnpm turbo run lint typecheck test build
```

La CI de GitHub fait la même chose à chaque push.

## Organisation

| Dossier                  | Contenu                                                                   |
| ------------------------ | ------------------------------------------------------------------------- |
| `apps/<app>`             | Les API : un dossier par module, avec son contrôleur et ses workflows     |
| `packages/<module>`      | Ce que plusieurs API utilisent d'un module : événements, blocs            |
| `packages/db`            | Les tables (`src/tables`), leurs migrations et le client de la base       |
| `packages/workflow`      | Le moteur des workflows durables : étapes, reprises, attentes, événements |
| `packages/queue`         | La connexion à Valkey, qui réveille les workflows                         |
| `packages/env`, `logger` | La configuration et les logs                                              |
| `tooling/`               | Les configurations partagées de TypeScript, Vitest et Rspack              |

Une table de plus : un fichier dans `packages/db/src/tables`, exporté par `schema.ts`, puis
`pnpm --filter @repo/db db:generate`.
