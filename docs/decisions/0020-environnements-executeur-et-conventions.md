# 0020. Quatre environnements, l'exécuteur et les conventions du code

Date : 15 novembre 2026. Statut : accepté. Complète l'ADR 0019, et en remplace les points cités plus bas.
Sa section « L'infrastructure » est remplacée par l'ADR 0021 : une seule image. Révisé le 22 novembre 2026 :
chaque module range ses workflows et ses événements dans ses dossiers (voir « Révision du 22 novembre
2026 »). Révisé le 9 décembre 2026 : le mode test suit l'environnement choisi, Local ou Dev (voir
« Révision du 9 décembre 2026 »).

## Contexte

Après l'ADR 0019, la maquette de l'outil a été reprise en entier, console comprise, au cours de plusieurs
tours de notes du propriétaire. Elle tient sur la page « Maquette finale » du canevas « Éditeur de
workflows » : 60 écrans en 10 groupes.

En chemin, le propriétaire a tranché :

- les environnements ;
- l'infrastructure ;
- les conventions du code ;
- plusieurs détails de l'éditeur et de la console.

Cet ADR les rassemble avant le développement. Les décisions sur le moteur tiennent : un moteur maison,
Postgres source de vérité, BullMQ seulement pour le réveil, les tables `wf`.

## Décision

### Quatre environnements : Local, Dev, Staging, Production

- **Local est le projet sur la machine du développeur**, sur la branche `dev` par défaut. Il fait tourner ce
  que le développeur a récupéré avec git (`pnpm dev`), et l'outil ne le déploie pas.
  - **La console le lit directement depuis le navigateur**, sur `http://localhost:<port>`, même quand l'outil
    est hébergé sur un serveur distant. Ses données ne passent jamais par le serveur de l'outil.
  - **Sa clé d'administration** reste dans ce navigateur.
  - **Le mode test tourne sur Local, et sur Dev** (révision du 9 décembre 2026) : points d'arrêt,
    « Avancer le temps », envoi d'événements, base de test. Il fait tourner toutes les applications du
    projet ensemble. L'outil ne démarre pas le projet
    local : il affiche « Connecté à votre projet local », ou « Lancez-le avec pnpm dev ».
- **Dev est l'application que fait tourner l'exécuteur** (plus bas), redéployée à chaque commit sur la
  branche `dev`. Son adresse et sa clé sont automatiques.
- **Staging (`staging`) et Production (`main`)** sont déployés par le développeur, chez l'hébergeur de son
  choix. L'outil ne les déploie pas : il les lit par leur API d'administration.
- **La branche par défaut et la protection** d'un environnement se modifient dans son formulaire. L'onglet
  « Dépôt » des réglages du projet les montre en lecture, avec un lien vers chaque environnement. Staging et
  Production sont protégés.
- **Les couleurs** : Local #54cc8e, Dev #4fc1c9, Staging #9499a0, Production #e787d3.
- **Les quatre viennent avec le projet** (décembre 2026) : ils sont créés avec lui, dans cet ordre, et
  partent avec lui. On n'en ajoute pas, on n'en supprime aucun seul.
  - **Se modifient** : leur nom, leur icône, leur couleur, leur branche, leur protection, et les adresses
    et clés de Staging et Production.
  - **Ne changent pas** : leur identifiant (`local`, `dev`, `staging`, `production`), qui est dans les
    adresses de la console, et ce qu'ils sont (lu par le navigateur, déployé par l'outil, déployé par le
    développeur).
  - **Dev attend le dépôt du projet** : l'outil le déploie dès que le dépôt est créé. « Redéployer »
    réessaie si l'exécuteur n'a pas pu.
  - **L'éditeur s'ouvre sur la branche de Local**, `dev`, quand le dépôt l'a : Production protège `main`
    dès la création du projet.

### Lire Local depuis le navigateur

- **Le navigateur appelle `localhost` directement.** En mode développement seulement, l'API d'administration
  des projets générés accepte ces appels :
  - l'en-tête qui autorise une page de tout site, sans cookie : la clé protège l'API, et un autre site ne
    la connaît pas. L'outil peut ainsi être hébergé n'importe où sans rien régler dans le projet ;
  - l'en-tête qu'exige Chrome pour un accès au réseau local.

  Chrome demande la permission une fois. Firefox l'accorde. Safari, plus strict, reste à vérifier.

- **L'outil vérifie à qui il parle.** À la première connexion, `GET /admin/v1/meta` doit répondre le même
  projet. Il dit aussi la branche que le développeur a sortie. Pour l'instant, l'outil compare
  l'identifiant de l'application qui répond (`meta.app.id`) à celui qu'il attend.
- **Local est l'un des quatre environnements du projet**, à part de Dev. L'outil garde ses adresses,
  jamais sa clé, et ne l'appelle jamais : ses routes de lecture lui répondent 409. `pnpm bootstrap` donne la
  même clé à chaque application du projet : le navigateur en garde une.
- **Le navigateur lit Local avec le même code que le serveur.** La lecture d'un environnement (le lecteur
  de l'API d'administration, la santé, les routes) est dans un paquet partagé, `@repo/environment-reader`.
  Le client de la console sert depuis le navigateur les routes d'un environnement lu par le navigateur, avec
  les mêmes réponses que l'API de l'outil.
- **Les outils du mode test** (point d'arrêt, avancer le temps, envoyer un événement, réinitialiser la base)
  sont des routes de l'API d'administration actives en développement, et dans Dev, que l'exécuteur lance
  avec `ADMIN_TEST_MODE=on` (révision du 9 décembre 2026).
- **Un projet local éteint** n'efface rien : la console affiche « Votre projet local ne répond pas », avec
  les dernières valeurs grisées.
- **Le site d'abord.** Une application de bureau viendra plus tard, en emballant la même application web avec
  Electron ou Tauri. Elle pourra en plus lire les fichiers, lancer `pnpm dev` et se passer des permissions du
  navigateur.

### L'infrastructure

L'outil se lance avec docker compose, de la même façon sur la machine du propriétaire et sur un serveur.

- **Le conteneur de l'outil** porte l'API et le site : la console, l'éditeur, les brouillons, les projets et
  les environnements, ainsi que le relais vers les API d'administration.
- **La base de l'outil** (Postgres et Valkey) est réservée à l'outil.
- **L'exécuteur** est un conteneur séparé qui fait tout le travail des projets : git, `pnpm install`, `tsc`,
  le lint, `nocode check`, le serveur de langage de l'éditeur de code, drizzle-kit et les migrations.
  - **Chaque projet** a son dossier et son utilisateur système, avec des limites de mémoire, de processeur et
    de durée.
  - **L'outil ne lui parle** que par une liste fermée d'actions, sur le réseau interne : jamais de commande
    libre.
  - **Le code des projets** (scripts d'installation, application Dev) ne voit jamais la base ni les secrets de
    l'outil.
  - **Aucun accès au démon Docker** n'est nécessaire.
- **Dev de chaque projet** tourne dans l'exécuteur, avec sa propre base.
- **Plus tard, avec plusieurs utilisateurs,** l'exécuteur pourra donner à chaque projet un conteneur ou une
  micro-VM, derrière la même liste d'actions.

### Le dépôt et les commits

- **Un projet peut démarrer sans dépôt distant.** Son code vit alors dans l'exécuteur, avec un git local et
  sans serveur git maison. On relie un dépôt plus tard, et l'outil prévient tant que le code ne vit que
  là. Le dépôt relié peut être vide, ou être un monorepo existant.
- **Les commits** portent le nom et l'e-mail réglés dans l'outil (gardés dans le navigateur) jusqu'à
  l'arrivée des comptes. Les comptes seront nécessaires avant d'héberger l'outil sur un serveur ouvert à
  d'autres.
- **Une option du projet** peut imposer une convention aux titres de commit (Conventional Commits, ou une
  expression régulière).

### Les applications

- **Les applications sont les dossiers `apps/*` du dépôt.** « Nouvelle application » crée le dossier à partir
  du modèle d'API du projet.
  - L'outil les relit sur la branche par défaut quand une page du projet s'ouvre (révision du 7 décembre
    2026). Un dossier est une API s'il dépend de `@nestjs/core` et de `@repo/workflow`, un site s'il
    dépend de `vite`. Les autres sont « Pas reconnue », avec leur raison.
  - La table `applications` garde ce que le code ne dit pas : le nom dans la console, le groupe, et les
    adresses et les clés de chaque environnement. Un dossier parti laisse sa ligne, « Pas de dossier
    dans le dépôt », jusqu'à ce qu'on la supprime. Elle ne se supprime pas tant que son dossier est là.
- **L'adresse et la clé** de chaque application sont saisies pour Staging et Production. Celles de Dev sont
  automatiques. Pour Local, l'adresse est `localhost` et le port de l'application.
- **Site reste « À venir »** tant que le type web n'existe pas.

### Les conventions du code

- **Que du TypeScript, plus aucun JSON.** Les schémas Zod de `packages/definition` restent seulement le modèle
  en mémoire de l'éditeur.
  - Aucune compatibilité n'est gardée avec l'ancien format ni avec les projets générés jusqu'ici.
  - Le projet d'exemple Boutique est réécrit dans ces conventions.
- **Un élément se reconnaît au suffixe de son fichier**, rangé dans n'importe quel dossier :

  | Suffixe        | Élément            | Forme                          |
  | -------------- | ------------------ | ------------------------------ |
  | `.workflow.ts` | un workflow        | une classe `@Workflow`         |
  | `.function.ts` | une fonction       | une classe `@WorkflowFunction` |
  | `.event.ts`    | un événement       | `defineEvent`                  |
  | `.table.ts`    | une table          | une table Drizzle              |
  | `.type.ts`     | un type de données | un schéma Zod nommé, plus tard |

  Le dossier `packages/db/src/tables/` garde les tables, car la base est commune. ~~Les dossiers
  `workflows/`, `events/` et `functions/` disparaissent.~~ Chaque module range ses workflows dans
  son dossier `workflows/` et ses événements dans son dossier `events/` (révision du 22 novembre 2026).

- **Les blocs disparaissent.** Tout code réutilisable est une fonction (`@WorkflowFunction`), qu'elle soit
  écrite dans l'éditeur ou à la main.
  - Appelée depuis un workflow, une fonction compte pour une étape.
  - ~~Une fonction écrite à la main se lit comme un workflow : l'éditeur la décompose en étapes, et seul ce
    qu'il ne reconnaît pas reste un bloc de code.~~ Une fonction n'a que des actions, pas d'étapes : un
    workflow a des étapes, et chacune ses actions, alors que chaque méthode d'une fonction est le corps
    d'une seule étape, celle du workflow qui l'appelle. L'éditeur la lit comme les actions d'une étape
    (Lire, Insérer, Mettre à jour, un appel HTTP), et ce qu'il ne reconnaît pas reste une action « Code »
    (révision du 8 décembre 2026, par le propriétaire).
- **Les types de données (plus tard)** se déclarent dans `packages/types`.
  - Le champ d'un type peut être un autre type.
  - Toutes les tables de champs ont une case « Tableau » : entrées, sorties, charges utiles, champs d'un
    type, colonnes d'une table (tableaux Postgres).
- **Le moteur et la base des projets générés** se changent dans nocode-platform : `packages/workflow` et
  `packages/generator/base`. Rien ne passe par template-monorepo, qui n'a rien à voir avec ce projet.

### Les données et les événements de table

- **La page « Base de données »** d'un environnement a trois onglets : Données, MCD et Moteur.
  - **« Données »** parcourt une table : choix de la table, recherche, tri, filtres, colonnes à déplacer ou
    masquer.
  - **En Local, en Dev et dans les environnements non protégés**, on y ajoute, modifie et supprime des
    lignes.
  - **Dans un environnement protégé**, c'est « Lecture seule : environnement protégé ».
  - **Le schéma** (colonnes, relations) ne se change pas là : il se change dans l'éditeur, sur la table, et
    la migration part au commit.
  - Ces données passent par une nouvelle révision de l'API d'administration.
- **Une table propose ses événements** (`orders.inserted`, `orders.updated`, `orders.deleted`), désactivés par
  défaut.
  - Les activer ajoute l'événement au code du projet : un brouillon à commiter.
  - L'événement est émis par un **déclencheur Postgres**, créé par la migration, qui écrit dans la boîte
    d'envoi du moteur dans la même transaction que l'écriture.
  - Il attrape donc toutes les écritures, même hors de l'application.
  - Le schéma des tables `wf` ne change pas : le déclencheur y ajoute seulement des lignes, comme
    `ctx.emit`.
- **Une table déclare ses relations** (`orders.product_id` → `products.id`), et le MCD les dessine.

### L'éditeur et la console

- **L'éditeur a besoin d'au moins 1 024 px.** Sur un téléphone ou une tablette, il affiche « À faire sur un
  écran plus large ». La console reste disponible sur téléphone et tablette.
- **Une seule palette, Ctrl K** (« Aller à… »), pour les fichiers, les éléments, les pages, les runs et les
  commandes.
- **Un seul format pour la lecture seule** : « Lecture seule : <raison> ».
- **Les fenêtres de création** ne demandent que l'identité : nom, slug, déclencheur et dossier. Les champs
  s'ajoutent ensuite, sur la page de l'élément.
- **La page d'un workflow dans la console** montre l'organigramme du code déployé en lecture seule (« Lecture
  seule : code déployé », « Ouvrir dans l'éditeur »), puis, plus tard, les runs posés sur ses étapes.
- **Toute action de l'outil passe par son API**, avec des permissions. Le futur connecteur MCP et l'assistant
  IA en seront de simples clients : l'IA écrit des brouillons, ne commite pas sans permission, et chacune de
  ses actions est marquée dans le journal du projet.

## Ce que cet ADR remplace dans l'ADR 0019

- **Les dossiers conventionnels** (`workflows/`, `events/`, `blocks/`) : remplacés par les suffixes de fichier.
  Revu le 22 novembre 2026 : les suffixes restent, et chaque module range de nouveau ses workflows et ses
  événements dans `workflows/` et `events/`.
- **Les blocs écrits à la main** (`defineBlock`) : remplacés par les fonctions.
- **« Un conteneur Docker isolé par projet » et la proposition « Docker sans clé de la maison »** (exécuteur
  derrière un proxy du socket Docker) : remplacés par un exécuteur unique, sans accès à Docker, avec un
  dossier et un utilisateur par projet.
- **Le passage des changements du moteur « par le template »** : tout se fait dans nocode-platform.
- **Le mode test sur un environnement Test à part** : il tourne sur Local et sur Dev.

## Premier lot de code

Dans l'ordre :

1. **Le serveur d'exécution** : le conteneur de l'exécuteur, la liste d'actions, un travail à la fois par
   projet, les limites, le docker compose de l'outil.
2. **Le dépôt** :
   - créer un projet sans dépôt distant (git local dans l'exécuteur), ou relier une URL avec son jeton ;
   - récupérer et pousser ;
   - l'explorateur de tous les fichiers ;
   - l'éditeur de code (CodeMirror, avec le serveur de langage de l'exécuteur).
3. **Les brouillons** par branche et par fichier, la fenêtre « Changements » et le commit, les branches et
   les branches protégées.
4. **Dev** redéployé dans l'exécuteur à chaque commit sur `dev`.

Viendront ensuite :

- Local lu par le navigateur, et le mode test ;
- l'index des éléments, puis l'organigramme et la pile en lecture ;
- la modification visuelle ;
- les fonctions et les appels de workflows ;
- les données et les événements de table.

## Conséquences

- **La conception (sections 2, 3 et 7) suit cet ADR.**
- **Les nouvelles dépendances**, chacune à valider par le propriétaire au moment du code : les paquets
  CodeMirror, un client LSP et un parseur TypeScript.
- **Les tests :**
  - les tests d'aller-retour sur Boutique (lire, réimprimer, retrouver le même fichier) passent avant toute
    modification visuelle ;
  - les tests de l'exécuteur couvrent l'isolement entre deux projets, les limites, et un travail qui
    échoue ;
  - le gros des tests est fait avant que le propriétaire teste lui-même.
- **Les points ouverts** sont le vocabulaire (« Défaire », « Pour défaire », « En cas d'échec »,
  « Toujours »), que la maquette applique, et Safari pour la lecture de Local.

## Révision du 22 novembre 2026

Le propriétaire veut des dossiers rangés : **chaque module range ses workflows dans son dossier
`workflows/` et ses événements dans son dossier `events/`**, et non tous ses fichiers côte à côte.

- **Par module, pas pour toute l'application** : `apps/api/src/orders/workflows/create-order.workflow.ts`,
  `apps/api/src/orders/events/order-created.event.ts`, `apps/api/src/orders/shipping/workflows/…` pour un
  sous-module.
- **La racine** range les siens dans `apps/api/src/workflows/`, à côté du branchement du moteur
  (`workflows.module.ts`), et dans `apps/api/src/events/`.
- **Un package partagé** range ses événements dans `packages/<module>/src/events/`, comme ses blocs dans
  `blocks/`.
- **Le suffixe reste ce qui dit ce qu'est un fichier** : l'index des éléments le reconnaît dans
  n'importe quel dossier, et un fichier écrit à la main ailleurs reste lu.
- **Les fonctions** iront de même dans `functions/` quand le générateur les écrira.

## Révision du 9 décembre 2026

Le propriétaire, en testant depuis Dev, est tombé sur le mode test de Local : « les tests sur dev
doivent refléter dev ». **Le mode test suit l'environnement choisi dans le projet : Local ou Dev.**
Staging et Production n'en ont pas : on les teste sur l'application déployée elle-même, depuis la branche
`staging` ou `main`.

- **Dev ouvre son mode test.** L'exécuteur le lance avec `ADMIN_TEST_MODE=on`, à côté de
  `ADMIN_DATA_WRITES`. Sans ce réglage, une application lancée en production n'a pas de mode test :
  Staging et Production restent comme avant. `ADMIN_TEST_MODE=off` le ferme en développement.
- **L'outil relaie le mode test de Dev**, comme ses autres routes, avec la clé qu'il garde : des routes
  `/projects/:projectId/environments/:environmentId/applications/:applicationId/test/…`. Il refuse
  Staging et Production (403), et Local (409), que le navigateur lit lui-même.
- **Le navigateur répond aux mêmes routes pour Local**, avec le même lecteur
  (`@repo/environment-reader`) : la console appelle le mode test de la même façon dans les deux
  environnements.
- **Dans l'éditeur, « Tester » vise l'environnement de la console**, celui que montre la barre latérale,
  et l'en-tête le dit : « Mode test · Dev ». Sur Staging et Production, « Tester » est indisponible et dit
  pourquoi, comme sur un Local que ce navigateur n'a pas encore relié.
- **Un Dev déployé avant ce réglage** n'a pas encore son mode test : la console dit de le redéployer.
  **Un projet généré avant ce réglage** ne le lit pas : redéployé, son Dev reste fermé tant que son
  code ne l'a pas repris (`apps/api/src/env.ts` et ce qui en dépend, comme la base du générateur).
