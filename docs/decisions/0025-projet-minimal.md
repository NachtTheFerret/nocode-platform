# 0025. Un projet minimal : les applications et les paquets à la demande

Date : 9 décembre 2026. Statut : accepté. Change un point de l'ADR 0017 (l'« API principale » donnée
à chaque projet) et garde celui de l'ADR 0022 sur l'administration.

## Contexte

Le propriétaire, le 9 décembre 2026 :

- **Pas d'API imposée.** La création d'un projet ne doit pas imposer une API : un utilisateur qui
  n'en veut pas n'a pas à en avoir une.
- **Rien d'inutile.** Un projet ne doit pas porter de paquet qu'il n'utilise pas : pas de
  `packages/db` sans base de données. Le but est un projet aussi minimal que possible.

Aujourd'hui, un projet part de toute la base du générateur (`packages/generator/base`) :

- une API dans `apps/api`, « API principale », que « Nouveau projet » impose ;
- les paquets `db`, `env`, `logger`, `queue` et `workflow` ;
- Postgres et Valkey dans `docker/compose.yaml` ;
- `pnpm bootstrap`, qui écrit les `.env`, démarre les conteneurs et crée la première migration.

Le même jour, il a demandé si l'administration devait être une API à part, créée seule avec le
projet. C'était sa proposition du 22 novembre 2026, mise de côté par l'ADR 0022 avec son accord. Il
la garde de côté, la raison tenant toujours :

- seules les API écrivent la base et font tourner les workflows ;
- un projet sans API n'a donc rien à administrer ;
- une application d'administration à part serait un processus de plus à héberger dans chaque
  environnement.

## Décision

### Le socle

**Un projet part du socle, et de rien d'autre.** Le socle, c'est ce qu'il faut pour un dépôt
TypeScript vide :

- `package.json`, avec `format`, `lint` et `typecheck` ;
- `pnpm-workspace.yaml` ;
- `turbo.json` et `tsconfig.json` ;
- `.oxfmtrc.json` et `oxlint.config.ts` ;
- `.gitignore` et le README du projet ;
- `tooling/tsconfig`.

« Nouveau projet » ne demande plus de première application. Son champ « Première application »
devient un choix : « Aucune pour l'instant », par défaut, ou une API, avec son nom et son dossier.
Le « Premier démarrage » ne fait que ce que le projet a : l'installation toujours, la première
migration s'il a une base.

### Les pièces

**Le reste vient par pièces.** Le premier élément qui en a besoin apporte la sienne. L'outil écrit
les fichiers de la pièce en brouillons, dans le même commit que l'élément. La fenêtre de création
le dit avant : « Ajoute aussi : la base de données (`packages/db`, Postgres) ».

| Pièce              | Ce qu'elle ajoute                                                                                               | Qui l'apporte                              | Ce qu'elle demande                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| Une API            | `apps/<id>`, son module d'administration, `pnpm bootstrap`                                                      | « Nouvelle application »                   | `env`, `logger`, `tooling/rspack-config`, `tooling/vitest-config` |
| La base de données | `packages/db`, Postgres dans `docker/compose.yaml`, les migrations                                              | la première table, ou le moteur            | `env`                                                             |
| Le moteur          | `packages/workflow`, `packages/queue`, Valkey dans `docker/compose.yaml`, le module des workflows de chaque API | le premier workflow, événement ou fonction | la base de données, et une API                                    |

- **Une pièce apporte celles qu'elle demande.** Le premier workflow d'un projet vide apporte ainsi
  le moteur, la base et une API.
- **Un workflow tourne dans une API.** Sans API, la fenêtre du workflow propose d'en créer une dans
  le même geste, avec son nom et son dossier.
- **Une table sans API reste permise.** Rien ne la lit tant qu'aucune API ne s'en sert, et la console
  le dit.
- **Les fichiers partagés reçoivent la part de chaque pièce.**
  - Le catalogue de `pnpm-workspace.yaml` reçoit les versions de la pièce.
  - Les services de `docker/compose.yaml`, et le fichier lui-même, viennent avec la base et le
    moteur.
  - Les scripts `infra:up` et `infra:down` du `package.json` arrivent avec le premier conteneur.
  - `pnpm bootstrap` écrit les `.env` et démarre les conteneurs des pièces présentes.
  - Le `schema.ts` de `packages/db` n'exporte les tables `wf` qu'avec le moteur.
  - Le principe est celui des fonctionnalités du template (ADR 0012), mais c'est l'outil qui écrit,
    pas une commande.
- **Les types d'application à venir** (web, bot, mobile) auront leurs propres pièces, sur le même
  modèle.
- **Les projets n'ont pas de lockfile aujourd'hui.** Chaque travail de l'exécuteur lance
  `pnpm install`, qui installe ce qu'une pièce ajoute. Si un lockfile vient un jour, l'exécuteur le
  commitera avec la pièce.

### Retirer une pièce

**Jamais seul.** Une pièce est inutilisée quand aucun élément n'en a besoin et qu'aucun fichier
n'importe ses paquets (`@repo/db`, par exemple).

- L'accueil de l'éditeur et l'onglet « Dépôt » des réglages listent les pièces du projet. Une pièce
  inutilisée y porte « Inutilisée » et le bouton « Retirer ».
- Retirer écrit la suppression de ses fichiers en brouillons, et la fenêtre « Changements » la
  commite comme le reste.
- Retirer la base ne touche à aucune donnée d'un environnement : seul le code part.

### L'administration reste dans chaque API

L'ADR 0022 ne change pas : `/admin/v1` est un module de chaque API. Il sert ce que le projet a :

- `meta` et `app`, toujours ;
- les données (`tables`) avec la base ;
- les workflows, les runs, le moteur, le mode test et les statistiques avec le moteur.

`meta.features` le dit. Une révision suivante de l'API d'administration nomme aussi les routes de la
révision 0 (`workflows`, `runs`), pour qu'une API sans moteur puisse les taire.

La console ne demande pas les runs d'un projet sans moteur. Ses pages le disent, avec le geste qui
l'apporte, au lieu d'une erreur : « Ce projet n'a pas encore de workflow », puis « Nouveau
workflow ».

### Les environnements

- **Dev déploie les API du projet.** Sans API, il ne déploie rien et le dit : « Rien à déployer :
  le projet n'a pas encore d'application ».
- **L'exécuteur ne crée la base et le Valkey de Dev** que pour les pièces présentes. Il saute
  l'étape « Base de données » d'un projet sans base.
- **Local fait de même avec `pnpm bootstrap`.** Staging et Production déploient ce que le dépôt
  contient.

### Les projets existants

Ils gardent toutes leurs pièces. L'outil leur montre seulement celles qui sont inutilisées, avec
« Retirer ». Rien ne se migre : ni leur code, ni la base de l'outil.

## Options écartées

- **Une application d'administration créée seule avec le projet** (`apps/admin`) : écartée par
  l'ADR 0022, et de nouveau le 9 décembre 2026 (plus haut).
- **Garder toute la base et retirer à la demande** : le projet porterait par défaut ce que le
  propriétaire ne veut pas y voir.
- **Retirer une pièce dès qu'elle ne sert plus** : un fichier écrit à la main peut s'en servir sans
  que l'index le voie. L'utilisateur décide.
- **Demander les pièces à la création** (cases « Base de données », « Workflows ») : l'utilisateur
  ne sait pas encore ce qu'il lui faudra. L'élément qui en a besoin le sait.

## Conséquences

Le travail se fait dans cet ordre, chaque étape gardant les projets d'aujourd'hui intacts :

1. **Le générateur.** La base se découpe en socle et en pièces : une liste des chemins de chaque
   pièce, et la part de chacune dans les fichiers partagés. `starterFiles` donne le socle, avec ou
   sans API, et une fonction donne les fichiers d'une pièce pour un projet. Le module
   d'administration se découpe de même. `check-project` vérifie le projet complet, comme
   aujourd'hui, puis le socle seul et le socle avec une API. Les tests du générateur couvrent
   chaque combinaison.
2. **L'exécuteur et l'API de l'outil.** Les travaux sautent ce que le projet n'a pas (la migration,
   la base de Dev, le démarrage sans API). « Nouveau projet » peut créer un projet sans
   application.
3. **La console.**
   - « Nouveau projet » sans application imposée.
   - Les fenêtres « Nouvelle table », « Nouveau workflow », « Nouvel événement » et « Nouvelle
     fonction » apportent les pièces qui manquent, et le disent.
   - Les pages d'un projet sans moteur ou sans API disent ce qui manque.
4. **Retirer une pièce inutilisée.**

L'ADR 0017 donnait « API principale » à chaque projet : un projet n'a plus d'application tant que
l'utilisateur n'en crée pas.
