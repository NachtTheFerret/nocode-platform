# @repo/generator

Transforme une définition no-code (`packages/definition`) en un monorepo TypeScript complet,
rangé comme un projet écrit à la main, et qui ne dépend pas de la plateforme.

```bash
pnpm --filter @repo/generator generate <dossier de la définition> <dossier du projet>
pnpm --filter @repo/db db:generate
```

La commande valide la définition, génère le monorepo, formaté, et le fusionne dans le dossier du
projet (créé s'il n'existe pas) avec ce que l'utilisateur y a modifié. Elle ne touche ni à la base,
ni à git ; le projet démarre ensuite avec `pnpm install` puis `pnpm bootstrap`. Ce qu'elle doit
savoir de la génération précédente (les versions des workflows, le contenu de chaque fichier
généré) reste à côté de la définition, dans `generation.json` : jamais dans le projet.

## La base des monorepos

`base/` contient tout ce qu'un monorepo généré a sans dépendre de la définition : la
configuration de pnpm, Turborepo, TypeScript, oxlint et oxfmt, le Docker de développement, la CI
GitHub, `pnpm bootstrap`, le modèle d'une API Nest et ses tests, et les packages `db`, `env`,
`logger`, `queue` et `workflow`. Elle appartient à la plateforme : rien n'y vient du template des
applications du propriétaire, et on la modifie directement ici.

- **`base/apps/api` est le modèle des applications de type `api`** : il est copié dans
  `apps/<id>` pour chaque application de ce type, avec `{{APP_NAME}}` (son `id`, aussi le nom de
  son package) et `{{APP_PORT}}` (son `port`, 3000 par défaut). Son `package.json` reçoit les
  packages des modules partagés qu'elle importe.
- **Le moteur des applications générées est une copie à elles,** dans `base/packages/workflow`,
  avec ses tests de torture. Le générateur les retire des projets des utilisateurs ;
  `check-project` les garde et les fait tourner. Ce moteur évolue indépendamment de celui de la
  plateforme. Il porte aussi ce que le code généré utilise : `defineBlock`, `httpRequest` et
  `toResponse` (`@repo/workflow/runtime`).
- **Deux fichiers changent de nom en sortant :** `gitignore` et `oxlint-config.ts`, qui
  s'appliqueraient sinon à la plateforme.
- **`{{PROJECT_NAME}}` et `{{PROJECT_TITLE}}`** reçoivent le nom du projet (`name` de
  `project.json`).
- **Le formatage se fait en mémoire,** avec le `.oxfmtrc.json` de la base : le projet n'a besoin de
  rien d'installé pour être généré.

## Ce qui est écrit

Chaque application a son dossier dans `apps/`. Une application sert les modules que liste son
document (`apps/<id>.json`), avec leurs sous-modules ; l'application qui n'en liste aucun sert la
racine et le reste. Dans une application, le code est rangé par module : un module est un dossier,
et un sous-module un dossier dans un dossier.

```
apps/api/src/                    l'application principale
├─ app.module.ts                 importe les modules de l'application, avec ce qu'a la racine
├─ app.controller.ts             les routes de la racine
├─ events/<event>.ts             les événements de la racine
├─ workflows/
│  ├─ workflows.module.ts        le moteur, qui découvre les workflows des modules (base)
│  ├─ workflow.decorator.ts      @Workflow et WorkflowRun (base)
│  └─ <id>.ts                    les workflows de la racine
├─ orders/                       le module orders
│  ├─ orders.module.ts           ses workflows en providers, ses événements par forFeature
│  ├─ orders.controller.ts       une route par workflow HTTP du module
│  ├─ events/order-created.ts    un événement par fichier
│  ├─ workflows/create-order.ts  une classe @Workflow par fichier, et ses anciennes versions
│  └─ blocks/                    ses blocs custom, écrits à la main
└─ …
apps/shipping/src/               une autre application, qui sert orders/shipping
└─ orders/shipping/…             rangé de la même façon, dans son parent
packages/orders/src/             ce que plusieurs applications utilisent du module orders
├─ events/order-created.ts
└─ blocks/                       ses blocs, écrits à la main
packages/db/src/
├─ schema.ts                     les tables, et celles du moteur
└─ tables/<table>.ts             une table Drizzle par document, à plat : la base est commune
```

**Ce qu'une seule application utilise reste dans cette application ; ce que plusieurs utilisent va
dans le package de son module** (`@repo/orders`, `@repo/orders-shipping` pour un sous-module,
`@repo/shared` pour la racine). Un événement est utilisé par l'application de son module, et par
celles dont un workflow le déclenche, l'émet ou l'attend ; un bloc, par l'application de son module
et par celles qui l'appellent. Les tables restent toutes dans `packages/db`. Chaque module déclare
au moteur de son application ses propres événements, et ceux des modules d'autres applications que
ses workflows utilisent.

**Chaque application a son moteur, qui ne prend que les runs de ses workflows**, réveillés par sa
propre file (`wf-wake-<id>`). Un événement passe d'une application à l'autre par la base : le
dispatcher qui le traite crée les runs de toutes les applications, réveille ceux de la sienne, et
le rattrapage des autres réveille les leurs (en une seconde). Les migrations s'appliquent au
démarrage d'une seule application à la fois, sous un verrou Postgres. Les tests des applications
passent l'un après l'autre : ils partagent la base de test.

## Régénérer : la fusion à trois

L'utilisateur peut modifier le code généré : la génération suivante garde ses modifications. Pour
chaque fichier, elle compare trois versions : la base, ce que la génération précédente avait écrit
(gardé par la plateforme dans `generation.json`), le fichier tel que le projet l'a laissé, et la
nouvelle génération. C'est la fusion de `pnpm features update` du template, par
`git merge-file`.

| Le projet…                                  | La génération…          | Résultat                                     |
| ------------------------------------------- | ----------------------- | -------------------------------------------- |
| n'a pas touché au fichier                   | le change               | Nouvelle version                             |
| l'a modifié                                 | ne le change pas        | Rien ne bouge                                |
| l'a modifié                                 | le change ailleurs      | Les deux modifications                       |
| l'a modifié                                 | change les mêmes lignes | Marqueurs de conflit, fichier signalé        |
| l'a supprimé                                | ne le change pas        | Il reste supprimé                            |
| l'a supprimé                                | le change               | Il reste supprimé, et c'est signalé          |
| n'a pas touché au fichier                   | ne l'écrit plus         | Supprimé : un workflow retiré ne laisse rien |
| l'a modifié                                 | ne l'écrit plus         | Gardé, et signalé                            |
| a un fichier écrit à la main au même chemin | en écrit un nouveau     | Fusionné comme deux ajouts : conflit signalé |

Ce que la génération n'a jamais écrit (les blocs, les tests écrits à la main) n'est pas touché. La
commande donne la liste de ce qui est à regarder et sort en erreur ; `generation.json` avance
quand même : le projet a le résultat, marqueurs compris, et la génération suivante part de
celle-ci. Les correctifs de la base, comme une évolution du moteur, arrivent par la même voie.

**Les workflows sont des classes Nest.** Chacune est décorée `@Workflow({ slug, trigger, input })`
et implémente `run(ctx, input)` ; son module la déclare dans ses `providers`, et elle peut recevoir
des services par injection (`@Inject`). Au démarrage, le moteur découvre les classes `@Workflow` des
modules que l'application importe, et les événements qu'ils déclarent avec
`WorkflowsModule.forFeature({ events })` : il n'y a pas de liste à tenir. Un contrôleur lance un
workflow par `this.workflows.run(CreateOrderWorkflow, body)`. Les événements restent des constantes
(`defineEvent`), un fichier chacun.

Quelques noms sont pris : un module ne s'appelle pas `app` ou `health` à la racine, ni `workflows`,
`events` ou `blocks` à aucun niveau. Deux modules qui donneraient la même classe (`shop-items` et
`shop/items`) sont refusés, comme un module partagé dont le package aurait le nom d'un package du
projet (`db`, `queue`, `workflow`…) et une application qui aurait le nom du projet.

## Comment une définition devient du code

```mermaid
flowchart LR
  D["Une étape du JSON"] --> Q{"Où ?"}
  Q -->|"dans une transaction"| T["Une instruction dans le ctx.step de la transaction"]
  Q -->|"ailleurs"| S["Un ctx.step avec son id"]
  S --> O["attempts, backoff, onFailure, undo"]
```

- **Une `transaction` est un seul `ctx.step`.** Ce qu'elle écrit est rendu pour les étapes suivantes.
- **Une branche, un tour de boucle ou un `try` ont leur propre `ctx`,** avec `ctx.scope` et `ctx.try` :
  les clés d'étape restent des chemins.
- **Dans un workflow durable, une expression qui décide d'un `if` ou d'une boucle est journalisée.**
  Au rejeu, elle garde sa valeur.
- **Ce qui peut être `null` est lu avec `?.`** : un `db.get` sans `or_fail`, un `wait_for` expiré, une
  étape ignorée avec `null`.
- **Les noms choisis par le générateur ont une majuscule** (`productsTable`, `stepInfo`) : les `id` de
  la définition sont en snake_case, ils ne peuvent donc pas les masquer.

**Le journal montre ce sur quoi chaque étape travaille** (`steps.input`) : les filtres d'un
`db.get`, les valeurs d'un `db.insert` ou d'un `db.update`, la méthode, l'URL et le corps d'un
`http.request`, les entrées d'un bloc. Jamais les `headers`, qui portent souvent un jeton. Ces
valeurs sont recalculées pour le journal : une expression qui n'est pas pure (un tirage aléatoire,
l'heure) peut y montrer une autre valeur que celle utilisée.

Une entrée vient du chemin si son nom y figure (`/orders/:id`), sinon du corps (`POST`, `PUT`,
`PATCH`) ou de la query (`GET`, `DELETE`), où les nombres et les booléens sont convertis.

## Les versions

À chaque génération, chaque workflow est comparé à celui de la génération précédente.

| Changement                                               | Résultat                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| Ajouter une étape à la fin, modifier un réglage          | Même version : un run en cours peut continuer                   |
| Retirer, déplacer, remplacer une étape, changer son `op` | Nouvelle version, l'ancienne reste dans le code                 |
| Ajouter une étape dans un bloc                           | Nouvelle version : au rejeu, elle passerait avant les suivantes |
| Workflow HTTP                                            | Jamais de version : aucun run ne dure                           |
| Événement : autre chose qu'ajouter un champ optionnel    | Refusé                                                          |

## Vérifier le code généré

```bash
pnpm --filter @repo/generator check-project [--keep]
```

Génère le monorepo entier de la boutique et des définitions de `fixtures/operations` (un document
par élément) dans `../nocode-check-project`, avec une deuxième API (`fixtures/shipping.json`) qui
sert `orders/shipping`, puis le lance comme son utilisateur : `pnpm install`, `pnpm bootstrap`, et
le check complet avec les tests du moteur, `fixtures/boutique.test.ts` et
`fixtures/shipping.test.ts`. Le projet a ses propres conteneurs, sur les ports 55432 et 56379 :
l'infrastructure de la plateforme continue de tourner. Comptez quelques minutes ; à
lancer avant de fusionner un changement du générateur. Le dossier est supprimé à la fin, sauf avec
`--keep` ou en cas d'échec ; la commande suivante le supprime de toute façon.

## Blocs custom

```bash
pnpm --filter @repo/generator blocks <dossier du projet> <dossier de la définition>
```

Importe chaque fichier des dossiers `blocks/` des applications et des packages des modules
partagés, et écrit `blocks/<id>.json`, avec le module de son dossier (ou de son package) :
l'éditeur construit son formulaire sans exécuter le code du projet.

## Limites

- Une ancienne version reste dans le code pour toujours : la retirer quand plus aucun run ne
  l'utilise (`draining`, `retired`) demande de lire la base du projet déployé.
- Les événements automatiques des tables (`orders.created`…) ne sont pas générés.
- Une erreur dans une expression TypeScript apparaît au `typecheck` du projet, dans le code généré.
- Un bloc écrit à la main ne change pas de place tout seul : quand une deuxième application
  l'appelle, il faut le déplacer dans le package de son module.
- La base de test d'un développeur garde les runs qu'une application crée pour une autre : ils
  s'exécutent aux tests suivants de celle-ci.

| Fichier dans `src/` | Rôle                                             |
| ------------------- | ------------------------------------------------ |
| `generate.ts`       | L'ensemble : valide, compare, liste les fichiers |
| `layout.ts`         | Où va chaque chose, et les noms déjà pris        |
| `monorepo.ts`       | La base, et le modèle copié pour chaque app      |
| `assembly.ts`       | Les modules, `app.module.ts`, `schema.ts`…       |
| `workflow.ts`       | Une fonction de workflow                         |
| `controller.ts`     | Le contrôleur et les événements d'un module      |
| `fields.ts`         | Les tables Drizzle et les schémas Zod            |
| `compare.ts`        | Ce qui casse les runs en cours                   |
| `read.ts`           | La lecture des documents                         |
| `project.ts`        | L'écriture dans un projet                        |
| `check-project.ts`  | La vérification dans un vrai projet              |
| `cli.ts`            | Les commandes                                    |
