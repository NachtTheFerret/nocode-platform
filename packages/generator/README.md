# @repo/generator

Transforme une définition no-code (`packages/definition`) en un monorepo TypeScript complet,
rangé comme un projet écrit à la main, et qui ne dépend pas de la plateforme.

```bash
pnpm --filter @repo/generator generate <dossier de la définition> <dossier du projet>
pnpm --filter @repo/db db:generate
```

La commande valide la définition, écrit le monorepo, formaté, dans le dossier du projet (créé s'il
n'existe pas). Elle ne touche ni à la base, ni à git ; le projet démarre ensuite avec
`pnpm install` puis `pnpm bootstrap`. Ce qu'elle doit savoir de la génération précédente (les versions des workflows, les
fichiers écrits) reste à côté de la définition, dans `generation.json` : jamais dans le projet.

## La base des monorepos

`base/` contient tout ce qu'un monorepo généré a sans dépendre de la définition : la
configuration de pnpm, Turborepo, TypeScript, oxlint et oxfmt, le Docker de développement, la CI
GitHub, `pnpm bootstrap`, l'API Nest et ses tests, et les packages `db`, `env`, `logger`, `queue`
et `workflow`. Elle appartient à la plateforme : rien n'y vient du template des applications du
propriétaire, et on la modifie directement ici.

- **Le moteur des applications générées est une copie à elles,** dans `base/packages/workflow`.
  Ses tests restent dans la plateforme (`packages/workflow`), et il évolue indépendamment du
  moteur de la plateforme elle-même.
- **Deux fichiers changent de nom en sortant :** `gitignore` et `oxlint-config.ts`, qui
  s'appliqueraient sinon à la plateforme.
- **`{{PROJECT_NAME}}` et `{{PROJECT_TITLE}}`** reçoivent le nom de l'app (`name` de `app.json`).
- **Le formatage se fait en mémoire,** avec le `.oxfmtrc.json` de la base : le projet n'a besoin de
  rien d'installé pour être généré.

## Ce qui est écrit

Le code est rangé par module : un module est un dossier, et un sous-module un dossier dans un
dossier. Ce qui n'a pas de module est à la racine de l'API.

```
apps/api/src/
├─ app.module.ts                 importe les modules du projet, avec ce qu'a la racine
├─ app.controller.ts             les routes de la racine
├─ events/<event>.ts             les événements de la racine
├─ workflows/
│  ├─ workflows.module.ts        le moteur, qui découvre les workflows des modules (base)
│  ├─ workflow.decorator.ts      @Workflow et WorkflowRun (base)
│  ├─ runtime.ts                 defineBlock, les appels HTTP d'une étape, les réponses JSON
│  └─ <id>.ts                    les workflows de la racine
├─ orders/                       le module orders
│  ├─ orders.module.ts           ses workflows en providers, ses événements par forFeature
│  ├─ orders.controller.ts       une route par workflow HTTP du module
│  ├─ events/order-created.ts    un événement par fichier
│  ├─ workflows/create-order.ts  une classe @Workflow par fichier, et ses anciennes versions
│  ├─ blocks/                    ses blocs custom, écrits à la main
│  └─ shipping/…                 un sous-module, rangé de la même façon
└─ …
packages/db/src/
├─ schema.ts                     les tables, et celles du moteur
└─ tables/<table>.ts             une table Drizzle par document, à plat : la base est commune
```

Une génération réécrit ce qu'elle produit et retire ce que la précédente avait écrit et qu'elle
n'écrit plus : un workflow supprimé ne laisse pas de fichier. Le reste du projet n'est pas touché.
La fusion à trois avec ce que l'utilisateur a modifié viendra ensuite (conception, phase 2b).

**Les workflows sont des classes Nest.** Chacune est décorée `@Workflow({ slug, trigger, input })`
et implémente `run(ctx, input)` ; son module la déclare dans ses `providers`, et elle peut recevoir
des services par injection (`@Inject`). Au démarrage, le moteur découvre les classes `@Workflow` des
modules que l'application importe, et les événements qu'ils déclarent avec
`WorkflowsModule.forFeature({ events })` : il n'y a pas de liste à tenir. Un contrôleur lance un
workflow par `this.workflows.run(CreateOrderWorkflow, body)`. Les événements restent des constantes
(`defineEvent`), un fichier chacun.

Quelques noms sont pris : un module ne s'appelle pas `app` ou `health` à la racine, ni `workflows`,
`events` ou `blocks` à aucun niveau, et un workflow de la racine ne s'appelle pas `runtime`. Deux modules qui donneraient la même classe (`shop-items` et `shop/items`) sont refusés.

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
par élément) dans `../nocode-check-project`, puis le lance comme son utilisateur : `pnpm install`,
`pnpm bootstrap`, et le check complet avec `fixtures/boutique.test.ts`. Le projet a ses propres conteneurs, sur les ports 55432
et 56379 : l'infrastructure de la plateforme continue de tourner. Comptez quelques minutes ; à
lancer avant de fusionner un changement du générateur. Le dossier est supprimé à la fin, sauf avec
`--keep` ou en cas d'échec ; la commande suivante le supprime de toute façon.

## Blocs custom

```bash
pnpm --filter @repo/generator blocks <dossier du projet> <dossier de la définition>
```

Importe chaque fichier des dossiers `blocks/` de l'API et écrit `blocks/<id>.json`, avec le module
de son dossier : l'éditeur construit son formulaire sans exécuter le code du projet.

## Limites

- Une ancienne version reste dans le code pour toujours : la retirer quand plus aucun run ne
  l'utilise (`draining`, `retired`) demande de lire la base du projet déployé.
- Les événements automatiques des tables (`orders.created`…) ne sont pas générés.
- Une erreur dans une expression TypeScript apparaît au `typecheck` du projet, dans le code généré.

| Fichier dans `src/` | Rôle                                             |
| ------------------- | ------------------------------------------------ |
| `generate.ts`       | L'ensemble : valide, compare, liste les fichiers |
| `layout.ts`         | Où va chaque chose, et les noms déjà pris        |
| `monorepo.ts`       | La base, avec le nom du projet                   |
| `assembly.ts`       | Les modules, `app.module.ts`, `schema.ts`…       |
| `workflow.ts`       | Une fonction de workflow                         |
| `controller.ts`     | Le contrôleur et les événements d'un module      |
| `fields.ts`         | Les tables Drizzle et les schémas Zod            |
| `compare.ts`        | Ce qui casse les runs en cours                   |
| `read.ts`           | La lecture des documents                         |
| `runtime.ts`        | Le fichier copié dans chaque projet              |
| `project.ts`        | L'écriture dans un projet                        |
| `check-project.ts`  | La vérification dans un vrai projet              |
| `cli.ts`            | Les commandes                                    |
