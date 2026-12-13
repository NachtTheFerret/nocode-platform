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

Poussé sur GitHub, le dépôt fait la même chose à chaque push (`.github/workflows/ci.yml`).

## Journaux et traces

Chaque API écrit une ligne JSON par événement sur la sortie standard (pino) : `level` en nombre,
`time` en ISO 8601 UTC, `msg`. Chaque requête ouvre une trace OpenTelemetry (W3C Trace Context : un
`traceparent` reçu est continué, les appels sortants le propagent), et chaque ligne écrite pendant
une requête porte `trace_id`, `span_id` et `trace_flags`. `/health` et l'API d'administration
n'ouvrent pas de trace.

Rien ne part ailleurs tant qu'aucune variable `OTEL_*` ne le dit. Pour envoyer traces et journaux à
un collecteur OTLP, dans le `.env` d'une API :

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

`OTEL_SERVICE_NAME` (par défaut l'identifiant de l'application), `OTEL_RESOURCE_ATTRIBUTES`,
`OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_METRICS_EXPORTER` et `OTEL_SDK_DISABLED`
suivent la spécification. `src/telemetry.ts` démarre le SDK avant le reste de l'API : `src/main.ts`
l'importe en premier, puis `src/server.ts`.

L'API d'administration donne aussi ce que chaque API mesure d'elle-même depuis son démarrage
(`/admin/v1/metrics`) et la fin de ses journaux (`/admin/v1/logs`), en mémoire.

Elle sert enfin les actions de la console sur les runs (`/admin/v1/runs/:id/cancel`, `pause`,
`resume`, `retry`, `relaunch`) et sur les workflows (`PUT /admin/v1/workflows/:slug/enabled`, qui
coupe ou réactive un workflow). Un run en cours finit son étape, puis s'arrête avant la suivante.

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
