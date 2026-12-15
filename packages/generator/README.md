# @repo/generator

Transforme une définition no-code (`packages/definition`) en un monorepo TypeScript complet,
rangé comme un projet écrit à la main, et qui ne dépend pas de la plateforme.

```bash
pnpm --filter @repo/generator generate <dossier de la définition> <dossier du projet>
```

Pnpm lance les commandes dans `packages/generator` : donnez des chemins absolus.

La commande valide la définition, génère le monorepo, formaté, et le fusionne dans le dossier du
projet (créé s'il n'existe pas) avec ce que l'utilisateur y a modifié. Elle ne touche ni à la base,
ni à git. Dans le dossier du projet, la première fois : `pnpm install` puis `pnpm bootstrap`, qui
crée la première migration ; après une régénération : `pnpm install`, puis
`pnpm --filter @repo/db db:generate` si une table a changé. Ce qu'elle doit savoir de la génération
précédente (les versions des workflows, le contenu de chaque fichier généré) reste à côté de la
définition, dans `generation.json` : jamais dans le projet.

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
  avec ses tests de robustesse. Le générateur retire des projets des utilisateurs ces tests et ce
  qu'eux seuls lisent (leur configuration, `.env.example`) : `pnpm bootstrap` n'y écrit donc pas de
  `packages/workflow/.env`. `check-project` les garde et les fait tourner. Ce moteur évolue
  indépendamment de celui de la plateforme. Il porte aussi ce que le code généré utilise :
  `defineBlock`, `httpRequest`, `shownUrl` et `toResponse` (`@repo/workflow/runtime`).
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
├─ events/<event>.event.ts       les événements de la racine
├─ workflows/
│  ├─ <id>.workflow.ts           les workflows de la racine
│  ├─ workflows.module.ts        le moteur, qui découvre les workflows des modules (base)
│  └─ workflow.decorator.ts      @Workflow et WorkflowRun (base)
├─ identity.ts                   quelle application c'est : son id, son port, ce qu'elle sert
├─ orders/                       le module orders
│  ├─ orders.module.ts           ses workflows en providers, ses événements par forFeature
│  ├─ orders.controller.ts       une route par workflow HTTP du module
│  ├─ events/
│  │  └─ order-created.event.ts  un événement par fichier
│  ├─ workflows/
│  │  └─ create-order.workflow.ts une classe @Workflow par fichier, et ses anciennes versions
│  │                             (create-order.v1.workflow.ts)
│  └─ blocks/                    ses blocs custom, écrits à la main
└─ …
apps/shipping/src/               une autre application, qui sert orders/shipping
└─ orders/shipping/…             rangé de la même façon, dans son parent
packages/orders/src/             ce que plusieurs applications utilisent du module orders
├─ events/order-created.event.ts
└─ blocks/                       ses blocs, écrits à la main
packages/db/src/
├─ schema.ts                     les tables, et celles du moteur
└─ tables/<table>.table.ts       une table Drizzle par document, à plat : la base est commune
```

Le suffixe du fichier dit ce qu'il contient (ADR 0020) : `.workflow.ts`, `.event.ts`, `.table.ts`.
C'est ce que l'index des éléments lit. Chaque module range ses workflows dans `workflows/` et ses
événements dans `events/` (ADR 0020, révision du 22 novembre 2026).

**Ce qu'une seule application utilise reste dans cette application ; ce que plusieurs utilisent va
dans le package de son module** (`@repo/orders`, `@repo/orders-shipping` pour un sous-module,
`@repo/shared` pour la racine). Un événement est utilisé par l'application de son module, et par
celles dont un workflow le déclenche, l'émet ou l'attend ; un bloc, par l'application de son module
et par celles qui l'appellent. Les tables restent toutes dans `packages/db`. Chaque module déclare
au moteur de son application ses propres événements, et ceux des modules d'autres applications que
ses workflows émettent, attendent ou qui les démarrent : `createEngine` refuse un workflow dont
l'application ne déclare pas l'événement qui le démarre.

**Chaque application a son moteur, qui ne prend que les runs de ses workflows**, réveillés par sa
propre file (`wf-wake-<id>`). Le slug d'un workflow est unique dans le projet : le moteur reconnaît
les runs de son application à leur slug et à leur version. Un événement passe d'une application à
l'autre par la base : le dispatcher qui le traite crée les runs de toutes les applications,
réveille ceux de la sienne, et le rattrapage des autres réveille les leurs (en une seconde). Les
migrations s'appliquent au démarrage d'une seule application à la fois, sous un verrou Postgres.
Les tests des applications passent l'un après l'autre : ils partagent la base de test.

**Les workflows sont des classes Nest.** Chacune est décorée `@Workflow({ slug, trigger, input })`
et implémente `run(input)`, son code, dont les étapes sont des méthodes `@Step` ; son module la déclare
dans ses `providers`, et elle peut recevoir
des services par injection (`@Inject`). Au démarrage, le moteur découvre les classes `@Workflow` des
modules que l'application importe, et les événements qu'ils déclarent avec
`WorkflowsModule.forFeature({ events })` : il n'y a pas de liste à tenir. Un contrôleur lance un
workflow par `this.workflows.run(CreateOrderWorkflow, body)`. Les événements restent des constantes
(`defineEvent`), un fichier chacun.

Le décorateur dit aussi ce que le workflow fait vu du dehors, pour l'API d'administration
(`GET /admin/v1/app`) : sa documentation (`description`, le Markdown de la définition), le module
où elle le range (`module`, rien à la racine), la route de son déclencheur HTTP (`route`), les
événements que ses étapes émettent (`emits`) et ceux qu'elles attendent (`waits`), à toute
profondeur, chacun une fois. Le moteur ne les reçoit pas : son déclencheur et son code restent ce
qu'ils sont. `identity.ts`, écrit pour chaque application, dit son `id`, le port de son document
et les modules qu'elle sert (`root` pour l'application principale).

Quelques noms sont pris : un module ne s'appelle pas `admin`, `app`, `database`, `env`, `health`,
`logger` ou `valkey` à la racine (`app.module.ts` importe déjà ces modules), ni `workflows`, `events` ou
`blocks` à aucun niveau. Deux modules qui donneraient la même classe (`shop-items` et `shop/items`)
sont refusés, comme un module partagé dont le package aurait le nom d'un package du projet (`db`,
`queue`, `workflow`…) et une application qui aurait le nom du projet. Un workflow ne répond pas à
une route de la base : `GET /health`, `/docs`, `/docs-json` ou `/docs-yaml`, quelles que soient la
casse et une barre finale (une autre méthode sur ces chemins est acceptée), ni à aucune route sous
`/admin`, quelle que soit sa méthode : c'est l'API d'administration de chaque API, décrite dans le
README de son modèle. Un workflow HTTP ne porte pas non plus le nom d'une méthode de la base
(`check-health` donnerait `checkHealth`, déjà l'opération de `/health` ; `admin-list-runs` ou
`admin-test-start-run` donneraient celles de l'API d'administration et de son mode test). Ces
refus arrivent ensemble, chacun avec son document ; ceux des packages partagés viennent une fois
les autres levés.

## Régénérer : la fusion à trois

L'utilisateur peut modifier le code généré : la génération suivante garde ses modifications. Pour
chaque fichier, elle compare trois versions : la base (ce que la génération précédente avait écrit,
gardé par la plateforme dans `generation.json`), le fichier tel que le projet l'a laissé, et la
nouvelle génération. C'est la fusion de `pnpm features update` du template, par `git merge-file`.

| Le projet…                                                  | La génération…          | Résultat                                     |
| ----------------------------------------------------------- | ----------------------- | -------------------------------------------- |
| n'a pas touché au fichier                                   | le change               | Nouvelle version                             |
| l'a modifié                                                 | ne le change pas        | Rien ne bouge                                |
| l'a modifié                                                 | le change ailleurs      | Les deux modifications                       |
| l'a modifié                                                 | change les mêmes lignes | Marqueurs de conflit, fichier signalé        |
| l'a supprimé                                                | ne le change pas        | Il reste supprimé                            |
| l'a supprimé                                                | le change               | Il reste supprimé, et c'est signalé          |
| n'a pas touché au fichier                                   | ne l'écrit plus         | Supprimé : un workflow retiré ne laisse rien |
| l'a modifié                                                 | ne l'écrit plus         | Gardé, et signalé                            |
| a un fichier écrit à la main au même chemin                 | en écrit un nouveau     | Fusionné comme deux ajouts : conflit signalé |
| a un dossier là où la génération a un fichier, ou l'inverse | y écrit                 | Rien n'est écrasé, c'est signalé             |

Ce que la génération n'a jamais écrit (les blocs, les tests écrits à la main) n'est pas touché. La
commande donne la liste de ce qui est à regarder et sort en erreur ; `generation.json` avance
quand même : le projet a le résultat, marqueurs compris, et la génération suivante part de
celle-ci. Il est écrit d'un coup (un `.next` renommé) : une génération interrompue laisse le
précédent, entier. Un fichier que la génération n'a pas pu écrire, parce que le projet a un
dossier à sa place ou un fichier à la place de son dossier, garde sa base précédente, ou aucune :
un nouveau fichier est écrit par la génération suivante une fois la place libre, et un fichier
que le projet a remplacé reste retiré (signalé si la génération le change). Un dossier de projet
absent ou vide reçoit tout, comme à la première génération ; les versions des workflows restent,
pour les runs en cours. Les correctifs de la base, comme une évolution du moteur, arrivent par la
même voie.

## Mettre à jour le code de l'outil dans un projet

Un projet fait dans l'outil n'a pas de définition en JSON : son dépôt est la référence (ADR 0019).
`toolFiles(titre, applications, options)` donne tous les fichiers que l'outil écrit aujourd'hui pour
lui, son monorepo de départ et chacune de ses applications avec son port. L'API les compare au
dernier commit de l'outil dans le dépôt, et ouvre une demande de fusion (ADR 0030). Ce qui change
dans `base/` arrive donc aux projets existants : un fichier déplacé ou renommé ici est un fichier
supprimé et un autre ajouté là-bas, où ce que le développeur y avait changé devient un conflit.

## Comment une définition devient du code

Le code est ordinaire (ADR 0023) : chaque étape qui a un effet est une méthode `@Step` de la classe, que
`run(input)` appelle ; le reste du moteur est importé de `@repo/workflow`.

```mermaid
flowchart LR
  D["Une étape du JSON"] --> Q{"Où ?"}
  Q -->|"dans une transaction"| T["Une instruction de la méthode de la transaction"]
  Q -->|"ailleurs"| S["Une méthode @Step, nommée par son id"]
  S --> O["attempts, backoff, onFailure, undo, transactional"]
```

- **Une méthode prend ce qu'elle utilise du code de `run`** : l'entrée, la valeur des étapes d'avant,
  l'élément d'une boucle. Ses arguments sont typés : `Input`, `StepOutput<CheckoutWorkflow, "reserve">`
  pour ce qu'une étape a rendu.
- **Une `transaction` est une méthode `@Step({ transactional: true })`.** Ce qu'elle écrit est rendu
  pour les étapes suivantes. **Une écriture seule** (`db.insert`, `db.update`) l'est aussi : elle part
  avec l'enregistrement de son étape, une seule fois.
- **La base des étapes est `WORKFLOW_DB`**, injectée : dans une étape transactionnelle, c'est la
  transaction de l'étape.
- **Un `undo` est une méthode `<id>Undo`**, que `@Step({ undo })` nomme : elle reçoit ce que l'étape a
  rendu, puis ce qu'elle a pris, et ses étapes sont des méthodes, sous `undo:<clé de l'étape>`.
- **Une boucle prend ses éléments d'une méthode `<id>Items`**, qui type son élément ; chaque tour a son
  `group`, nommé `<id>[<index>]`, quand ses étapes enregistrent quelque chose. Une boucle dont les étapes
  ne lisent pas l'élément le nomme `_<as>`.
- **Un `try` est un `try` ordinaire, dans un `group` à son id** : un `rollback` dans son `catch` défait
  les étapes qu'il a tentées.
- **Dans un workflow durable, une expression qui décide d'un `if` ou d'une boucle est journalisée** : une
  petite étape `step(id, …)` pour un `if`, la méthode `<id>Items` pour une boucle. Au rejeu, elle garde
  sa valeur.
- **Ce qui peut être `null` est lu avec `?.`** : un `db.get` sans `or_fail`, un `wait_for` expiré, une
  étape ignorée avec `null`, et ce qu'une transaction ignorée aurait écrit, qui vaut `null`.
- **Une référence devient un accès :** sous le premier segment, un index (`0`, `12`) lit un élément
  de tableau, et toute autre clé, même commençant par un chiffre (`3ds`, `01`), une propriété :
  `label.body.3ds.0` donne `label.body["3ds"][0]`.
- **Une condition sur `null` devient `isNull` ou `isNotNull`** : `{ "col": null }` et
  `{ "col": { "ne": null } }`, car `= NULL` et `<> NULL` ne sont jamais vrais en SQL.
- **Les noms que le générateur choisit ont une majuscule** (`productsTable`, `Input`, `labelUndo`,
  `roundsItems`) : les `id` des étapes et les variables de boucle, en snake_case, ne peuvent pas les
  masquer. Les noms sans majuscule qu'il importe, reçoit ou donne à la classe (`input`, `z`, `eq`,
  `sql`, `step`, `sleep`, `emit`, `group`, `rollback`, `run`, `db`…) sont refusés par la validation
  comme nom d'étape ou de variable de boucle.

**Le journal montre ce sur quoi chaque étape travaille** (`steps.input`) : ce que sa méthode prend,
les clés qui nomment un secret masquées (`token`, `password`, `secret`, `apiKey`, `authorization`,
`cookie`), une adresse sans sa query, son fragment ni ses identifiants. Les `headers` d'un appel sont
écrits dans sa méthode : le journal ne les montre pas.

Une entrée vient du chemin si son nom y figure (`/orders/:id`), sinon du corps (`POST`, `PUT`,
`PATCH`) ou de la query (`GET`, `DELETE`), où les nombres et les booléens sont convertis. Dans une
réponse, un champ facultatif (une colonne ou une entrée facultative, un champ qui vaut `null` par
défaut, une sortie qu'une étape `code` peut omettre) peut être `null` ou absent : une requête qui
omet une entrée facultative que la réponse renvoie reçoit une réponse valide, pas une 500.

Une route sans paramètre répond avant une route à paramètre qui pourrait la prendre
(`/orders/latest` avant `/orders/:id`, `/health` avant `/:slug`), quel que soit l'ordre des
workflows et des modules : chaque application est créée avec
`routeResolutionStrategy: "specificity"` (`APP_OPTIONS`, dans `app.setup.ts` de la base).

## Les versions

À chaque génération, chaque workflow est comparé à celui de la génération précédente.

| Changement                                                                                        | Résultat                                                                |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Ajouter une étape à la fin, modifier une durée, des valeurs, `retry`…                             | Même version : un run en cours peut continuer                           |
| Retirer, déplacer, remplacer une étape ; changer son `op`, sa `table`, son `block` ou son `event` | Nouvelle version, l'ancienne reste dans le code                         |
| Ajouter une étape dans un bloc                                                                    | Nouvelle version : au rejeu, elle passerait avant les suivantes         |
| Changer la condition d'un `if` ou les éléments d'une boucle, sauf d'une expression à une autre    | Nouvelle version : au rejeu, le run prendrait une autre branche         |
| Retirer un workflow, puis le recréer avec le même `id`                                            | Nouvelle version, après la dernière : la base a les runs des anciennes  |
| Lire après une transaction une valeur qu'elle ne rendait pas                                      | Nouvelle version : ses runs en cours ne l'ont pas gardée                |
| Changer le déclencheur d'un workflow durable, même vers HTTP                                      | Nouvelle version : ses runs en cours gardent l'ancienne                 |
| Workflow HTTP à la génération précédente, même devenu durable                                     | Jamais de version : aucun run ne dure                                   |
| Événement : autre chose qu'ajouter un champ optionnel, même retiré puis remis                     | Refusé                                                                  |
| Retirer un événement, un bloc ou une table qu'une ancienne version utilise                        | Refusé, sur le document retiré : l'ancienne version ne compilerait plus |

Un événement retiré de la définition reste pour toujours dans `generation.json`, sous sa dernière
forme : ses émissions peuvent encore attendre dans la base du projet déployé. Remis avec le même
`id`, même plusieurs générations après, il ne revient que sous une forme que ces émissions savent
lire (la même, ou avec des champs optionnels en plus) ; toute autre forme est refusée.

L'ancienne version reste dans le même module, comme une classe à part : `FulfillOrderWorkflowV1`,
dans `fulfill-order.v1.ts`. Un workflow dont l'`id` finit comme elle (`fulfill-order-v1`) garde sa
propre classe, `FulfillOrderV1Workflow`.

## Vérifier le code généré

```bash
pnpm --filter @repo/generator check-project [--keep]
```

Génère le monorepo entier de la boutique et des définitions de `fixtures/operations` (un document
par élément) dans `../nocode-check-project`, avec une deuxième API (`fixtures/shipping.json`) qui
sert `orders/shipping`, puis le lance comme son utilisateur : `pnpm install`, `pnpm bootstrap`, et
le check complet avec les tests du moteur, `fixtures/boutique.test.ts` et
`fixtures/shipping.test.ts`. Il génère trois fois, comme un utilisateur qui régénère : d'abord avec
l'ancienne version de `job-versioned` (`fixtures/job-versioned.before.json`) ; puis, après des
modifications à la main, avec la version qui casse, et la fusion doit les garder sans conflit ;
enfin de la même définition, qui ne doit rien changer. Il ajoute ensuite ce que l'utilisateur écrit
à la main : le bloc `fixtures/send-invoice.ts` dans `packages/billing`, que `blocks` doit trouver
avec son module et décrire comme la définition, et les tests.

Le projet a ses propres conteneurs, sur les ports 55432 et 56379 : l'infrastructure de la
plateforme continue de tourner. Comptez quelques minutes ; à lancer avant de fusionner un
changement du générateur. Le dossier est supprimé à la fin, sauf avec `--keep` ou en cas d'échec ;
la commande suivante, lancée du même checkout, le supprime de toute façon.

Une seule vérification tourne à la fois sur la machine, quel que soit le checkout : un verrou dans
le dossier temporaire (`nocode-check-project-boutique.lock`), repris si son processus est mort.
Elle refuse, sans rien toucher, si Docker ne répond pas ou si les conteneurs du projet Docker
`boutique` appartiennent à un autre checkout : la lancer là-bas, ou
`docker compose -p boutique down -v`.

## Blocs custom

```bash
pnpm --filter @repo/generator blocks <dossier du projet> <dossier de la définition>
```

Importe chaque fichier `.ts` des dossiers `blocks/` des applications et des packages des modules
partagés, sauf leurs tests (`*.test.ts`), et écrit `blocks/<id>.json`, avec le module de son
dossier (ou de son package) : l'éditeur construit son formulaire sans exécuter le code du projet.
L'entrée y est décrite comme une étape la donne : un champ qui a une valeur par défaut n'est pas
requis. Une date est décrite comme une chaîne `date-time` ; ce que JSON Schema ne sait pas dire
(un `bigint`) comme une valeur quelconque. Un même `id` dans deux dossiers est refusé avant tout
import : la commande nomme les dossiers et sort en erreur sans rien écrire. La version d'un
document monte quand le nom, l'entrée ou la sortie du bloc change. Le projet doit être installé
(`pnpm install`) : un bloc importe `zod` et `@repo/workflow/runtime` du projet.

## Limites

- Une ancienne version reste dans le code pour toujours : la retirer quand plus aucun run ne
  l'utilise (`draining`, `retired`) demande de lire la base du projet déployé.
- Retirer une colonne qu'une ancienne version écrit ou filtre, ou changer les entrées d'un bloc
  qu'elle appelle, n'est pas refusé : l'erreur n'apparaît qu'au `typecheck` du projet. Seuls un
  événement, un bloc ou une table retirés le sont.
- Les événements automatiques des tables (`orders.created`…) ne sont pas générés.
- Une expression qui n'est pas du TypeScript arrête la génération, au formatage, avec le fichier
  généré où elle est ; une erreur de type apparaît au `typecheck` du projet, dans le code généré.
- Un bloc écrit à la main ne change pas de place tout seul : quand une deuxième application
  l'appelle, il faut le déplacer dans le package de son module.
- La base de test d'un développeur garde les runs qu'une application crée pour une autre : ils
  s'exécutent aux tests suivants de celle-ci.

## Les fichiers

| Fichier dans `src/` | Rôle                                                                  |
| ------------------- | --------------------------------------------------------------------- |
| `generate.ts`       | L'ensemble : valide, compare, liste les fichiers                      |
| `layout.ts`         | Où va chaque chose, et les noms déjà pris                             |
| `monorepo.ts`       | La base, et le modèle copié pour chaque app                           |
| `assembly.ts`       | Les modules, `app.module.ts`, `schema.ts`…                            |
| `workflow.ts`       | La classe `@Workflow` d'un workflow, ou d'une ancienne version gardée |
| `controller.ts`     | Le contrôleur d'un module, et le fichier d'un événement               |
| `fields.ts`         | Les tables Drizzle et les schémas Zod                                 |
| `source.ts`         | Les valeurs de la définition écrites en code, et les imports          |
| `names.ts`          | Les noms des variables, des classes et des fichiers                   |
| `compare.ts`        | Ce qui casse les runs en cours                                        |
| `read.ts`           | La lecture des documents                                              |
| `project.ts`        | La fusion à trois dans un projet, et le formatage                     |
| `blocks.ts`         | Les blocs custom : leurs dossiers, leurs fichiers, leur document      |
| `check-project.ts`  | La vérification dans un vrai projet                                   |
| `cli.ts`            | Les commandes                                                         |
| `loader.ts`         | Les imports sans extension, pour les commandes                        |
