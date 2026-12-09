# 0017 — Les applications d'un projet dans l'outil

- Date : 11 novembre 2026
- Statut : acceptée ; l'ADR 0022 la change sur un point : une seule clé par environnement, partagée
  par ses API, au lieu d'une par déploiement ; l'ADR 0025 sur un autre : un projet n'a plus
  d'application tant que l'utilisateur n'en crée pas, au lieu de l'« API principale »

## Contexte

Le propriétaire a décidé de ranger la console en Projet → Environnement → Applications (lot
« Console par application », `docs/nocode/conception.md`, section 7). Jusque-là, un environnement
gardait une adresse et une clé : celles d'une de ses API. Un projet généré peut en avoir plusieurs,
plus des applications web, et chacune a sa propre adresse et sa propre `ADMIN_API_KEY` dans
chaque environnement.

## Décision

- Un projet a des **applications** (`applications`), déclarées à la main tant que l'outil ne lit
  pas la définition : un identifiant (celui de `apps/<id>.json`, que l'API d'administration
  donne), un nom et un type (`api` ou `web`), fixés à la création, sauf le nom.
- Un **déploiement** (`deployments`) est une application dans un environnement : son adresse,
  et pour une API sa clé scellée et la dernière description qu'elle a donnée (`GET
  /admin/v1/app`, jamais un run). Pas de ligne : l'environnement ne la déploie pas (« non
  déployée »). Ses clés étrangères portent le projet des deux côtés : un environnement ne peut
  pas déployer l'application d'un autre projet, la base elle-même le refuse.
- La clé est scellée liée au **déploiement** et à son adresse (`${id}\n${url}`, format `v2`).
- Projets et environnements ont un **identifiant** pour les adresses de la console, tiré du nom
  à la création (`slugOf` de `@repo/schemas`), numéroté s'il est pris (`cafe`, `cafe-2`), jamais
  `new`, puis fixé.
- La disposition du Flux était gardée une fois par projet (`flux_layouts`) ; le Flux en
  chaînes (lot 5 du grand test) n'a plus de boîtes à placer, et la table est retirée.

## La migration des environnements existants

Trois migrations dans l'ordre : drizzle-kit ajoute les tables et les identifiants (vides), une
migration **écrite à la main** déplace les lignes, puis drizzle-kit rend les identifiants
obligatoires et retire l'adresse et la clé des environnements. C'est la seule exception à « on ne
modifie pas `packages/db/migrations` », approuvée par le propriétaire le 11 novembre 2026 :
drizzle-kit ajoute et retire des colonnes, il ne déplace pas de lignes. Elle est faite par
`drizzle-kit generate --custom`, qui en garde le snapshot.

- Chaque projet qui a des environnements reçoit l'application `api` « API principale ».
- Chaque environnement devient son déploiement, **avec l'id de l'environnement** : une clé
  scellée pour `${environnement}\n${url}` s'ouvre pour le déploiement telle quelle (le SQL ne
  peut pas sceller de nouveau, le secret n'est que dans l'API). Une clé `v1` restait lue, et
  scellée en `v2` à son premier usage ; depuis le retrait des formes anciennes de l'API
  (12 novembre 2026), elle ne s'ouvre plus : elle se donne de nouveau (« Remplacer »).
- Les identifiants sont calculés en SQL par la même règle que `slugOf`, les plus anciens
  d'abord.

`apps/api/src/projects/migration.test.ts` joue ces migrations sur des lignes faites comme avant
elles. C'est une exception à ADR 0005 (« les tests ne migrent pas eux-mêmes ») : il joue leur SQL
dans un schéma propre au processus, dans une transaction annulée à la fin, jamais par le
migrateur de Drizzle, et ne touche pas aux tables que les autres tests partagent.

## Icône et couleur (ajout du 12 novembre 2026)

Un projet et un environnement prennent une icône et une couleur (colonnes `icon` et `color`,
vides par défaut), choisies parmi celles de la console (`PLACE_ICONS`, `PLACE_COLORS` dans
`@repo/schemas`) : une palette fixe plutôt qu'une couleur libre, pour que chacune se lise à 4,5:1
dans les deux thèmes. La couleur d'un environnement est l'accent de ses pages (un liseré en haut
de l'en-tête, la bascule, la barre latérale). Une Production sans couleur garde le magenta qu'elle
avait, repérée par son nom comme avant : aucune ligne n'est réécrite.

## Groupes et modules (ajout du 12 novembre 2026)

Le propriétaire veut ranger les applications d'un projet et les workflows d'une application.

- Une application rejoint un groupe, ou aucun (colonne `group`, un nom libre de 50 caractères au
  plus) : les applications se déclarent dans l'outil, leurs groupes aussi. Un groupe n'a pas de
  table à lui : il existe tant qu'une application le porte, et les réglages du projet proposent
  ceux qui existent. La barre latérale, la vue du projet et le filtre de la page Workflows les
  montrent, celles qui n'en ont pas d'abord, puis chaque groupe par son nom.
- Les modules viennent de la définition, source de vérité : le générateur donne le module de
  chaque workflow à sa description d'administration (`workflows[].module`, aucun à la racine) et
  range les routes de chaque module sous son chemin dans l'OpenAPI (`@ApiTags`). La console
  groupe workflows et routes par module, la racine d'abord. Un module s'ajoute dans la définition,
  pas dans l'outil.

## Conséquences

- L'API migre au démarrage, sans retour en arrière : avant de livrer cette version, copier la
  base de l'outil (README, « Livraison »).
- Tant que la console ne déclare pas les applications, un environnement ajouté déploie la
  première API du projet, déclarée `api` « API principale » s'il n'en a pas, et l'API de l'outil
  répond comme avant.
- La révision 2 de l'API d'administration dit quelle application répond : une adresse qui mène à
  une autre application que celle déclarée se verra.
