# {{PROJECT_TITLE}}

Un monorepo TypeScript : des API NestJS sur PostgreSQL, avec leurs workflows durables.

## Démarrer

Il faut Node 26, pnpm 12 et Docker.

```bash
pnpm install
pnpm bootstrap
pnpm turbo run dev
```

`pnpm bootstrap` écrit les fichiers `.env`, avec des mots de passe à eux, démarre Postgres et
Valkey dans Docker, écrit la première migration s'il n'y en a pas, puis applique les migrations.
Relancé, il garde ce qui existe. Les mots de passe sont ceux de `docker/.env`, ou, s'il a été
supprimé seul, ceux avec lesquels les applications se connectent au Postgres de Docker : les rôles
`app_rw` et `app_ro` de la base les reprennent (`docker/postgres/init/03-role-passwords.sh`), et
les adresses des `.env` qui y mènent (`localhost` ou `127.0.0.1`) aussi. Une adresse vers un autre
Postgres garde son mot de passe.

Chaque API écoute sur le `PORT` de son `.env` et sert sa documentation OpenAPI sur `/docs`. Les
jours suivants, `pnpm infra:up` redémarre Postgres et Valkey avant `pnpm turbo run dev`. Ils
prennent les ports 5432 et 6379 : un projet à la fois, après `pnpm infra:down` dans l'autre.

## Vérifier

```bash
pnpm format:check
pnpm turbo run lint typecheck test build
```

La CI de GitHub fait la même chose à chaque push.

## Organisation

| Dossier                  | Contenu                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `apps/<app>`             | Les API : un dossier par module, avec son contrôleur et ses workflows                                                 |
| `packages/<module>`      | Ce que plusieurs API utilisent d'un module : ses événements (`src/events`), ses blocs écrits à la main (`src/blocks`) |
| `packages/db`            | Les tables (`src/tables`), leurs migrations et le client de la base                                                   |
| `packages/workflow`      | Le moteur des workflows durables : étapes, reprises, attentes, événements                                             |
| `packages/queue`         | La connexion à Valkey, qui réveille les workflows                                                                     |
| `packages/env`, `logger` | La configuration et les logs                                                                                          |
| `tooling/`               | Les configurations partagées de TypeScript, Vitest et Rspack                                                          |

Le package d'un sous-module joint son chemin par des tirets (`orders/shipping` →
`packages/orders-shipping`) ; ce que plusieurs API utilisent de la racine va dans `packages/shared`.

Une table de plus : un fichier dans `packages/db/src/tables`, exporté par `schema.ts`, puis
`pnpm --filter @repo/db db:generate`. Le jeu d'essai est dans `packages/db/src/seed.ts` : le mode test de
l'outil no-code l'écrit dans la base de développement, ou dans celle de Dev, quand il la réinitialise.
