# Template monorepo

Monorepo TypeScript à dupliquer pour chaque projet : une API NestJS et une SPA React sur
PostgreSQL, et des fonctionnalités optionnelles (fichiers, images, bus, e-mails, comptes,
sauvegardes, bot Discord) que l'on garde ou non. Les choix de stack sont dans
[`docs/decisions/0000-decisions-de-stack.md`](docs/decisions/0000-decisions-de-stack.md), les
décisions prises pendant la construction dans les ADR suivants.

## Démarrage

Prérequis : Git, Docker (avec Compose), pnpm 12. Node 26 n'a pas besoin d'être installé :
pnpm le télécharge (`devEngines.runtime`). Corepack n'étant plus livré avec Node, pnpm
s'installe à part (installeur autonome ou `npm install --global pnpm@12`).

1. `pnpm install`
2. `pnpm bootstrap [nom]` : renomme le projet (paquet racine, projets Docker, et la base au
   premier lancement), crée les `.env` avec des secrets générés, ajoute le remote `template`,
   démarre l'infrastructure et applique les migrations. Sans nom, le projet prend celui du
   dossier tant qu'il porte celui du template, puis garde le sien. Relancer le script garde les
   valeurs des `.env` existants et y ajoute les variables apparues depuis ; après une erreur, il
   reprend où il s'est arrêté. Commiter ensuite ce qu'il a changé.
3. `pnpm --filter @repo/web exec playwright install chromium` (tests navigateur et e2e).
4. `pnpm turbo run dev`

| App       | URL                                              |
| --------- | ------------------------------------------------ |
| Front     | http://localhost:5173                            |
| API       | http://localhost:3000, documentation sur `/docs` |
| Exécuteur | http://localhost:3200, appelé par l'API seule    |

Ensuite, chaque jour : `pnpm infra:up`, puis `pnpm turbo run dev`. Les services de dev
prennent des ports fixes : un projet à la fois, après `pnpm infra:down` dans l'autre.

## Fonctionnalités

Le cœur (API, front, Postgres) est toujours là ; le reste est optionnel
([ADR 0012](docs/decisions/0012-fonctionnalites-optionnelles.md)). Sur une copie neuve du
template, `pnpm bootstrap` demande les fonctionnalités à garder (ou les prend dans
`--features files,images`, `all` ou `none`), retire les autres, et note dans `template.json`
celles du projet et la version du template dont elles viennent.

| Commande                         | Rôle                                                       |
| -------------------------------- | ---------------------------------------------------------- |
| `pnpm features list`             | Fonctionnalités du projet, et dernière version du template |
| `pnpm features add <nom>`        | Ajoute une fonctionnalité, et celles dont elle dépend      |
| `pnpm features delete <nom>`     | La retire, après confirmation si ses tables partent avec   |
| `pnpm features update [version]` | Passe le projet à la dernière version du template          |

Les commandes modifient les fichiers, puis lancent `pnpm install`, génèrent la migration et,
pour `add` et `update`, `pnpm bootstrap` ; elles ne commitent rien. Relire le diff, lancer la
vérification complète, puis commiter. Là où le projet et le template ont changé les mêmes
lignes, des marqueurs de conflit restent dans le fichier, comme après un merge. `update`
remplace les cherry-picks pour récupérer les améliorations du template, cœur compris. Partir
d'un arbre propre : le diff ne montre alors que leurs changements.

Le README et AGENTS.md du projet sont ceux du template, et les commandes les fusionnent comme
le reste : la doc propre au projet a sa place dans d'autres fichiers (`docs/`), à l'abri des
conflits. Quand le template cesse de versionner un fichier parce qu'il le génère désormais (la
liste des routes du front), `update` le retire aussi de l'index git, que le projet l'ait changé
ou non : la vérification le régénère.

<!-- feature:queue -->

**Bus** (`queue`) : Valkey et BullMQ, par lesquels les apps se passent des jobs
(`@repo/queue`).

<!-- end feature:queue -->

<!-- feature:workflow -->

**Workflows durables** (`workflow`, avec `queue`) : des suites d'étapes qui survivent aux crashs
et aux redémarrages (`@repo/workflow`, voir son README).

<!-- end feature:workflow -->

## Structure

```
apps/        api (NestJS), web (React), e2e (Playwright), et celles des fonctionnalités
packages/    schemas, env, logger, db, et ceux des fonctionnalités : Just-in-Time, sans build
tooling/     tsconfig, vitest-config, rspack-config, generators
scripts/     bootstrap et fonctionnalités
docker/      compose de dev, image Postgres avec les rôles
docs/        décisions (ADR), plan de tests
```

Chaque app et chaque package a son propre README. Le [plan de tests](docs/plan-de-tests.md)
liste chaque cas d'usage dans huit conditions, avec le test qui le vérifie.

## Commandes

| Commande                                   | Rôle                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `pnpm turbo run lint typecheck test build` | Vérification complète, comme en CI                                                         |
| `pnpm turbo run e2e`                       | Test de bout en bout (Playwright)                                                          |
| `pnpm turbo run generate`                  | Client de l'API et routes du front, après un changement de l'API (le dev ne le refait pas) |
| `pnpm format` / `pnpm format:check`        | Formatage oxfmt                                                                            |
| `pnpm infra:up` / `pnpm infra:down`        | Infrastructure de dev (`docker/compose.yaml`)                                              |
| `pnpm --filter @repo/db db:generate`       | Nouvelle migration après un changement de schéma                                           |
| `pnpm --filter @repo/db db:migrate`        | Appliquer les migrations (`db:migrate:test` pour la base des tests)                        |
| `pnpm turbo gen package`                   | Nouveau package (`nest-app`, `vite-app` pour une app)                                      |

Les tests qui touchent la base ou un autre service utilisent la vraie infrastructure : lancer
`pnpm infra:up` avant. Ils écrivent dans une base à eux, `app_test`, et laissent celle de dev
telle que vous la remplissez.

## Conventions

- **Versions** : toutes dans le catalog de `pnpm-workspace.yaml` (`"catalog:"` dans les
  `package.json`). Vérifier la version courante avec `pnpm view <paquet> dist-tags`. Drizzle
  est épinglé exactement sur son canal `rc`.
- **Sécurité des paquets** : âge minimum de 24 h, scripts d'installation et agent skills
  refusés par défaut ([ADR 0003](docs/decisions/0003-politique-des-paquets.md)). Relire le diff
  de `pnpm-workspace.yaml` après chaque installation.
- **Packages** : Just-in-Time, `exports` vers `src/*.ts`. Le code réservé à Node est séparé du
  code utilisable dans le navigateur.
- **Apps Nest** : bundlées par Rspack ; elles déclarent aussi les dépendances externes des
  `@repo/*` qu'elles importent ([ADR 0004](docs/decisions/0004-dependances-des-apps-bundlees.md)).
- **Imports** : sans extension. Alias internes `#src/*` dans les apps, `#scripts/*` pour les
  scripts ([ADR 0002](docs/decisions/0002-alias-src.md)).
- **TypeScript** : `tsc` est TypeScript 7 et fait foi. Le paquet `typescript` de la racine est
  un alias vers TypeScript 6 (`tsc6`) ; les outils qui importent l'API du compilateur (la CLI
  Nest) apportent le leur.
- **Environnement** : chaque package exporte son bloc t3-env, chaque app les compose. Un
  `.env` par app (non versionné) à côté d'un `.env.example`. Les variables lues par une tâche
  sont déclarées dans le `turbo.json` (ou `turbo.jsonc`) de son workspace.
- **Écritures** : seule l'API écrit en base.
- **Fonctionnalités** : le code d'une fonctionnalité vit dans ses dossiers, ou entre des
  marqueurs `feature:<nom>` dans les fichiers partagés ; `pnpm test` vérifie les marqueurs.
- **Langues** : code, commits et commentaires en anglais ; README et ADR en français.
  Commits au format Conventional Commits. lefthook formate et lint les fichiers indexés.

## Livraison

Un Dockerfile par app, à construire depuis la racine (`docker build -f apps/api/Dockerfile .`).
Ceux des apps générées par `turbo gen` reprennent celui de `apps/api` ou de `apps/web`.

L'API applique les migrations en attente à son démarrage, sans retour en arrière. Avant de livrer
une version qui en apporte, copiez la base : en développement, `docker compose -f
docker/compose.yaml exec -T postgres pg_dump -U postgres -Fc nocode_platform > avant.dump` ; en
production, la même commande sur le service `postgres` de `docker-compose.prod.yml`, avec le nom
de sa base. La
migration des applications (ADR 0017) déplace les environnements : c'est le cas.

Pas à pas sur un serveur Debian : [docs/deploiement.md](docs/deploiement.md).

En production, `docker-compose.prod.yml` se lance avec `.env.prod` (copie de
`.env.prod.example`) : `BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker compose -f
docker-compose.prod.yml --env-file .env.prod up -d --build`. La variable garde identique une
image qui n'a pas changé : sans elle, chaque livraison recrée Postgres. Caddy est le seul service exposé ; il obtient le certificat HTTPS de `SITE_ADDRESS`
et relaie `/api` vers l'API ; la page est revalidée à chaque visite, les fichiers construits
sont gardés en cache. Derrière une plateforme qui tient déjà les ports 80 et 443 (Coolify,
Dokploy…), retirer les `ports` du service `web` et mettre `SITE_ADDRESS=:80` : la plateforme
se charge du domaine et du HTTPS (le job `images` de la CI, qui joint Caddy sur `localhost`,
demande alors ses ports par un fichier d'override). Docker ne fait pas
tourner les logs des conteneurs par défaut : sur le serveur, `"log-driver": "local"` dans
`/etc/docker/daemon.json` les limite.

La CI (`.github/workflows/ci.yml`) lance toutes ses vérifications sur chaque push sur `main` et
chaque pull request.

## Brancher un cache Turbo distant auto-hébergé

Pas de cache distant au départ. Pour en ajouter un :

1. Héberger un serveur compatible avec l'API de cache de Turborepo, par exemple
   [turborepo-remote-cache](https://github.com/ducktors/turborepo-remote-cache) (image Docker,
   stockage local ou S3).
2. Définir `TURBO_API` (URL du serveur), `TURBO_TEAM` et `TURBO_TOKEN`, en local et dans la CI.
   Dans GitHub Actions : `TURBO_TOKEN` en secret, les deux autres en variables, ajoutés à
   l'`env` du job.
3. Optionnel : signer les artefacts avec `TURBO_REMOTE_CACHE_SIGNATURE_KEY`.

Les variables d'environnement que lisent les tâches étant déclarées dans `turbo.json`, le cache
reste fiable d'une machine à l'autre.

## Dépendances

Renovate (`renovate.json`) : un groupe « toolchain », une PR par version majeure, un âge
minimum d'un jour, Drizzle sur le tag `rc`, empreintes épinglées pour les images Docker et les
actions GitHub. Il faut installer l'application GitHub Renovate sur le dépôt.

## À surveiller

- TypeScript 7.1 (API stable) : retirer l'alias TypeScript 6 quand les outils l'adoptent.
- Drizzle 1.0 finale : quitter le canal `rc` (catalog et `renovate.json`).
- Vite et Vitest : revérifier l'émission des métadonnées de décorateurs
  ([ADR 0008](docs/decisions/0008-vitest-et-decorateurs.md)).
- PostgreSQL 19 : une version majeure ne lit pas les données de la précédente (Renovate ne la
  propose pas). Sauvegarder, changer le tag, puis restaurer sur un volume neuf.
- Vite+ : reconsidérer l'approche tout-en-un quand il aura mûri.

## Windows

Si Docker Desktop ne démarre pas (sockets Unix impossibles à supprimer, souvent à cause d'un
pilote de filtre du système de fichiers), Docker Engine dans WSL2 convient. Il faut alors exposer
le daemon sur `127.0.0.1`, activer le réseau `mirrored` et `instanceIdleTimeout=-1` dans
`.wslconfig`, et pointer un contexte Docker vers ce daemon.
