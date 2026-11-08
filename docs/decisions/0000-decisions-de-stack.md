# Template monorepo — décisions de stack

Nov 2, 2026 · @Wilfried Mainvielle

Le document de départ. Les ADR suivants en précisent ou en remplacent des points (scripts sans
`tsx`, infra en CI, services des fonctionnalités, mises à jour par `pnpm features`) : en cas
d'écart, ils font foi.

## Vue d'ensemble

Le template est un monorepo pnpm + Turborepo, dupliqué pour chaque nouveau projet. Il livre une API NestJS, une SPA React et un bot Discord, reliés par PostgreSQL et un bus Valkey + BullMQ.

| Domaine        | Choix retenu                                                                         |
| -------------- | ------------------------------------------------------------------------------------ |
| Format         | Template dupliqué par projet (dépôt template GitHub)                                 |
| Runtime        | Node.js 26 (LTS)                                                                     |
| Paquets        | pnpm 12 + catalogs                                                                   |
| Orchestration  | Turborepo 2                                                                          |
| Langage        | TypeScript 7 + alias TypeScript 6 pour les outils                                    |
| Build          | Packages Just-in-Time · CLI Nest + Rspack · Vite 8                                   |
| Lint / format  | oxlint type-aware · oxfmt                                                            |
| Tests          | Vitest 5 · Vitest Browser Mode · Playwright                                          |
| API            | NestJS 12 (Express) · Zod via Standard Schema · OpenAPI                              |
| Front          | SPA React · TanStack Router, Query, Form · orval · Tailwind v4 + shadcn/ui (Base UI) |
| Bot            | Necord 7 · discord.js v14                                                            |
| Données        | PostgreSQL 18 · Drizzle 1.0 RC · Valkey + BullMQ                                     |
| Config et logs | t3-env · nestjs-pino v5 · @nestjs/terminus                                           |
| Livraison      | Docker (turbo prune) · GitHub Actions · compose prod + Caddy                         |
| Outillage      | turbo gen · Renovate · ADR + AGENTS.md                                               |

Le navigateur passe par Caddy pour atteindre l’API ; le bot lit Postgres avec un rôle en lecture seule et échange des jobs avec l’API via Valkey.

## Fondations

Node et pnpm sont épinglés dans le dépôt : chaque projet dupliqué récupère automatiquement les mêmes versions.

- **Node.js 26** : LTS depuis le 28 octobre 2026, supporté jusqu'au 30 avril 2029. Épinglé via `devEngines.runtime` ; pnpm télécharge la version et l'inscrit au lockfile avec son checksum.
- **pnpm 12** : réécriture en Rust, même lockfile que pnpm 11. `packageManager` épinglé, catalogs pour une seule version par dépendance. Une clé inconnue dans `pnpm-workspace.yaml` devient une erreur.
- **Turborepo 2** : orchestration et cache des tâches. Pas de cache distant au départ.
- **TypeScript 7 + alias TS 6** : `tsc` est le compilateur natif TS 7 et fait foi. Les outils qui importent l'API du compilateur (CLI Nest…) apportent leur propre TS 6 ; l'alias donne `tsc6` à la racine.

```json
"devDependencies": {
  "@typescript/native": "npm:typescript@^7.0.2",
  "typescript": "npm:@typescript/typescript6@^6.0.2"
}
```

L'alias disparaîtra quand TypeScript 7.1 (API stable) sera adopté par les outils concernés.

## Build et configuration TypeScript

Tout le code est bundlé : les packages internes exposent leur source TypeScript, et chaque app la compile avec son propre bundler.

| Cible                  | Outil de build                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `apps/web`             | Vite 8 (Rolldown), plugin React v6 basé sur Oxc                                                         |
| `apps/api`, `apps/bot` | CLI Nest 12, builder Rspack (SWC) : bundle les `@repo/*`, laisse le reste des `node_modules` en externe |
| `packages/*`           | Just-in-Time : `exports` pointe vers `src/*.ts`, aucune étape de build                                  |

- Presets dans `tooling/tsconfig` (`@repo/tsconfig`) : `base`, `nest`, `react-vite`, `library`.
- `module: "preserve"` + `moduleResolution: "bundler"` : imports sans extension. Un script lancé directement par Node passe par `tsx` ou est bundlé.
- `strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `noFallthroughCasesInSwitch`.
- Alias internes à une app : subpath imports `#src/*` déclarés dans le champ `imports` du `package.json`.
- Imposés par les choix précédents : `isolatedModules`, décorateurs (`experimentalDecorators`, `emitDecoratorMetadata`) dans le preset `nest` seulement, `types` et `rootDir` explicites (défauts TS 7), `noEmit` partout.

## Qualité : lint, format, tests

L'outillage qualité repose sur l'écosystème Oxc et Vitest, avec Playwright pour le navigateur.

- **oxlint** en mode type-aware, config à la racine. Les plugins ESLint manquants passent par ses plugins JS si besoin.
- **oxfmt** : tri des imports et des classes Tailwind intégré. Prettier reste le repli. Une seule extension VS Code (Oxc) couvre les deux.
- **Vitest 5** : tests unitaires et d'intégration partout, e2e HTTP de l'API avec supertest.
- **Vitest Browser Mode** (provider Playwright) pour les composants React.
- **Playwright** dans `apps/e2e`, avec un test de fumée : la page charge et appelle l'API.
- Vérification de types en CI : `tsc --noEmit` (TS 7) reste la référence.

## Structure du dépôt

Trois dossiers : `apps/` pour ce qui se déploie, `packages/` pour le code partagé, `tooling/` pour la config et les générateurs.

```
.
├── apps/
│   ├── api/          NestJS 12
│   ├── web/          React + Vite 8
│   ├── bot/          Necord
│   └── e2e/          Playwright
├── packages/
│   ├── schemas/      schémas Zod partagés (navigateur + Node)
│   ├── env/          briques t3-env communes
│   ├── logger/       config Pino partagée
│   ├── db/           Drizzle : schéma, client, migrations
│   └── queue/        jobs BullMQ typés par leur schéma Zod
├── tooling/
│   ├── tsconfig/     presets TypeScript
│   └── generators/   turbo gen (package, nest-app, vite-app)
├── docker/           compose de dev (Postgres, Valkey)
├── docs/decisions/   ADR
├── AGENTS.md · README.md
├── oxlint.config.ts · .oxfmtrc.json · turbo.json
├── pnpm-workspace.yaml   workspaces + catalogs
└── package.json          devEngines Node 26, packageManager pnpm 12
```

- Scope `@repo/*` pour tous les packages internes : rien à renommer à la duplication.
- Un package par responsabilité : le code réservé à Node (`env`, `logger`, `db`, `queue`) est séparé du code utilisable dans le navigateur (`schemas`).
- Les configs de base partagées (Vitest, Rspack) vivent aussi dans `tooling/`.

## API HTTP

NestJS 12 en ESM sur Express, avec des schémas Zod partagés qui valident les requêtes et alimentent la doc OpenAPI.

- **Adaptateur Express** (arrêt propre natif en Nest 12). Passer à Fastify se fait en une ligne dans `main.ts`.
- **Validation** : `@Body({ schema })`, `@Query()`, `@Param()` avec les schémas Zod de `@repo/schemas` ; `StandardSchemaSerializerInterceptor` pour les réponses.
- **OpenAPI** : `@nestjs/swagger` 12 avec `standardSchemaConverter` + `zod-openapi`. Une tâche Turbo produit `openapi.json`, puis le front régénère son client : une route modifiée casse la compilation du front.
- **Sécurité incluse** (Nest 12.1) : cookies, protection CSRF, en-têtes de sécurité.
- **Santé** : endpoints `@nestjs/terminus` (Postgres, Valkey).

## Front

Une SPA React (pas de rendu serveur), bâtie sur la famille TanStack et servie en statique par Caddy.

- **TanStack Router** : routes en fichiers via le plugin Vite, paramètres et search params typés.
- **orval** en mode `fetch` : hooks TanStack Query et handlers MSW générés depuis `openapi.json`.
- **Tailwind v4 + shadcn/ui** sur Base UI (le défaut actuel de shadcn).
- **TanStack Form** avec des schémas Zod via Standard Schema : ceux de `@repo/schemas` pour les données que l'API vérifie aussi (`apps/web` en dépend dès le premier formulaire de ce genre ; ceux de Better Auth restent dans leur page).
- Pas de librairie de state global par défaut : TanStack Query porte les données serveur, l'URL l'état de navigation. Zustand au cas par cas.

## Bot Discord et bus d'événements

Le bot est une app Nest comme l'API, et les deux communiquent par un bus BullMQ sur Valkey.

- **Necord 7** (ESM) sur **discord.js v14** ; la v15 est encore en pré-version. L'option `development` limite les commandes à un serveur pendant le dev.
- Le bot réutilise l'outillage de l'API (CLI Nest + Rspack, preset `nest`, Vitest) et peut partager des modules Nest métier.
- **`@repo/queue`** : `defineJob(nom, schéma)` donne à chaque sorte de job sa file et son schéma Zod, pour que l'API et le bot parlent le même langage.
- **Flux** : toute écriture demandée par le bot devient un job traité par l'API ; les notifications de l'API vers le bot (un réglage changé depuis le front, par exemple) sont des jobs consommés par le bot.

## Données

PostgreSQL 18 avec Drizzle, Valkey pour le bus, et une seule app qui écrit en base : l'API.

- **PostgreSQL 18**. La 19 doit sortir le 19 novembre 2026 ; on y passera en changeant le tag de l'image Docker une fois qu'elle aura fait ses preuves.
- **Drizzle 1.0 RC** (canal `@rc`, ORM et kit ensemble), version exacte épinglée dans le catalog. Relations via `defineRelations()`. Passage à la 1.0 finale dès sa sortie.
- **Valkey** (licence BSD 3-Clause) pour BullMQ.

| Rôle Postgres | Utilisé par | Droits                          |
| ------------- | ----------- | ------------------------------- |
| `app_rw`      | `apps/api`  | Lecture et écriture, migrations |
| `app_ro`      | `apps/bot`  | Lecture seule                   |

Le bot lit directement la base pour répondre vite aux commandes ; toute écriture passe par un job traité par l'API. Les noms de rôles sont indicatifs.

## Environnement, logs, santé

Chaque app valide ses variables au démarrage et ne voit que ses propres secrets.

- **t3-env** (`@t3-oss/env-core`) : chaque package exporte son bloc de variables (`@repo/db`, `@repo/queue`…), chaque app les compose via `extends`. Préfixe `VITE_` côté front. Côté Nest, l'objet validé est exposé par un petit provider pour l'injection et les tests.
- **Un `.env` par app** + un `.env.example` versionné à côté. Chargement natif de Node (`--env-file`), sans dotenv.
- Les variables utilisées par chaque tâche sont déclarées dans `turbo.json`, pour que le cache reste fiable.
- **Logs** : Pino via `nestjs-pino` v5 (Nest 12.0.2+, pino 10, pino-http 11), config partagée dans `@repo/logger`.
- **Santé** : `@nestjs/terminus` pour Postgres, Valkey et la connexion Discord du bot. OpenTelemetry s'ajoutera par projet, quand le trafic le justifie.

## Docker, CI, déploiement

Docker sert l'infra en dev et chaque app en production ; GitHub Actions vérifie tout sur chaque PR.

- **Dev** : Docker Compose pour Postgres et Valkey uniquement ; les apps tournent nativement avec `turbo dev`.
- **Images** : un Dockerfile par app, multi-étapes, `turbo prune --docker` puis `pnpm deploy`, base `node:26-slim`, utilisateur non root. Le front est servi par Caddy.
- pnpm est installé explicitement : Corepack n'est plus livré avec Node depuis la 25.
- **CI GitHub Actions** : installation avec cache, puis `turbo run lint typecheck test build --affected`, puis Playwright avec Postgres et Valkey en services.
- Pas de cache Turbo distant au départ ; la procédure pour en brancher un auto-hébergé sera documentée.
- **Déploiement** : `docker-compose.prod.yml` d'exemple + Caddy en reverse proxy (HTTPS automatique). Réutilisable tel quel par un outil comme Coolify ou Dokploy.

## Générateurs, duplication, maintenance

Un nouveau projet démarre en deux commandes, et chaque projet peut récupérer plus tard les améliorations du template.

- **Générateurs `turbo gen`** dans `tooling/generators` : `package` (Just-in-Time), `nest-app` (Rspack, Vitest, env, Pino, santé, Dockerfile), `vite-app` (SPA React + TanStack). Leur config reste sans dépendance ESM, non supportée par `turbo gen`.
- **Nouveau projet** : bouton « Use this template » sur GitHub, puis `pnpm bootstrap`. Le script renomme le projet (racine, projet Docker, base), crée les `.env` avec des secrets générés, démarre Postgres et Valkey et lance les migrations.
- **Améliorations du template** : chaque projet garde un remote Git `template` ; une amélioration se récupère au cas par cas (cherry-pick ou merge). Procédure documentée.
- **Dépendances** : Renovate, avec un groupe « toolchain » (oxlint, oxfmt, TypeScript, Vite) et les versions majeures en PR séparées.
- **Documentation** : README racine (démarrage rapide) et par app/package, `docs/decisions/` pré-rempli avec les décisions de ce document, `AGENTS.md` à la racine et un lien `CLAUDE.md` vers lui.

## Points ouverts

Cinq vérifications techniques à faire pendant le scaffold, et deux sujets jamais tranchés.

**À valider pendant le scaffold**

- [ ] Dépendances requises (peer deps) de Necord 7 avec Nest 12.
- [ ] Tests Vitest des modules Nest : le support natif des métadonnées de décorateurs de Vite 8 suffit-il, ou faut-il `unplugin-swc` ?
- [ ] Config Rspack : bundler les `@repo/*`, laisser le reste en externe.
- [ ] Rôle Postgres en lecture seule pour le bot.
- [ ] Drizzle : épingler la RC exacte de l'ORM et du kit.

**Non tranchés**

- Hooks Git : lefthook proposé au départ, jamais discuté.
- Réglages VS Code partagés : `.vscode/settings.json` et extensions recommandées.

**À surveiller**

- TypeScript 7.1 (API stable) : retirer l'alias TS 6.
- Drizzle 1.0 finale.
- PostgreSQL 19.
- Vite+ : reconsidérer l'approche tout-en-un quand il aura mûri.

## Plan de construction

Huit phases, chacune terminée par une CI verte et un commit propre avant de passer à la suivante.

1. **Socle racine** : pnpm 12, catalogs, `devEngines` Node 26, Turborepo, TS 7 + alias, oxlint, oxfmt.
2. **Configs et packages de base** : `tooling/tsconfig`, `@repo/schemas`, `@repo/env`, `@repo/logger`.
3. **Infra de dev et données** : compose Postgres + Valkey, `@repo/db` (Drizzle, rôles), `@repo/queue`.
4. **`apps/api`** : santé, un schéma partagé, OpenAPI, un test, Dockerfile.
5. **`apps/web`** : routeur, client orval, shadcn/ui, un formulaire, un test Browser Mode, Dockerfile.
6. **`apps/bot`** : Necord, une commande en lecture, une écriture via job, Dockerfile.
7. **Bout en bout et livraison** : `apps/e2e`, CI GitHub Actions, `docker-compose.prod.yml` + Caddy.
8. **Outillage du template** : générateurs, `pnpm bootstrap`, Renovate, README, ADR, `AGENTS.md`.

## Sources

- [Node.js : calendrier de support](https://ecorpit.com/nodejs-development-company/)
- [pnpm 12](https://ecosistemastartup.com/pnpm-12-0-reescrito-en-rust-installs-2-3x-mas-rapidas/) · [pnpm : catalogs](https://pnpm.io/11.x/catalogs)
- [TypeScript 7 (Visual Studio Magazine)](https://visualstudiomagazine.com/articles/2026/07/08/typescript-7-arrives-to-rock-vs-code-with-go-powered-speed.aspx) · [TypeScript 7.1 Beta](https://www.digitalapplied.com/blog/typescript-7-1-beta-whats-new-what-to-test)
- [Vite 8](https://vite.dev/blog/announcing-vite8.html) · [Vite+ 1.0](https://github.com/voidzero-dev/vite-plus/releases/tag/v1.0.0)
- [Oxlint : linting type-aware](https://oxc.rs/docs/guide/usage/linter/type-aware.html) · [Oxfmt Beta](https://oxc.rs/blog/2026-02-24-oxfmt-beta)
- [NestJS 12](https://github.com/nestjs/nest/releases/tag/v12.0.0) · [@nestjs/swagger 12](https://github.com/nestjs/swagger/releases/tag/12.0.0) · [CLI Nest 12](https://github.com/nestjs/nest-cli/releases/tag/12.0.0)
- [Turborepo : Internal Packages](https://turborepo.dev/docs/core-concepts/internal-packages) · [Turborepo : générateurs](https://turborepo.dev/docs/guides/generating-code)
- [Necord : releases](https://github.com/necordjs/necord/releases) · [discord.js : v15](https://discordjs.guide/v15)
- [Drizzle : passage à la v1](https://orm.drizzle.team/docs/upgrade-v1) · [PostgreSQL 19 RC 1](https://www.postgresql.org/about/news/postgresql-19-rc-1-released-3409/)
- [Valkey vs Redis](https://oneuptime.com/blog/post/2026-03-31-redis-redis-vs-valkey-understanding-the-fork/view)
- [t3-env : Standard Schema](https://env.t3.gg/docs/standard-schema) · [nestjs-pino](https://www.npmjs.com/package/nestjs-pino)
- [Corepack retiré de Node 25](https://nodejs.org/dist/latest/docs/api/corepack.html) · [Docker avec turbo prune](https://computingforgeeks.com/turborepo-docker-builds-turbo-prune/)
- [Renovate vs Dependabot et catalogs pnpm](https://github.com/kin0992/dev-toolkit/pull/44) · [AGENTS.md](https://www.tembo.io/blog/agents-md)
