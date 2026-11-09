# @repo/generator

Transforme une définition no-code (`packages/definition`) en code TypeScript dans un projet créé
depuis le template : un code lisible, qui ne dépend plus de la plateforme.

```bash
pnpm --filter @repo/generator generate <dossier de la définition> <dossier du projet>
pnpm --filter @repo/db db:generate
```

La commande valide la définition, écrit les fichiers, les branche au projet et les formate. Elle
ne touche ni à la base, ni à git.

## Ce qui est écrit

| Dans le projet                                 | Contenu                                                      |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `packages/db/src/generated/<table>.ts`         | Une table Drizzle par document de `data/`                    |
| `apps/api/src/generated/workflows/<id>.ts`     | Une fonction de workflow, et sa définition dans `<id>.json`  |
| `apps/api/src/generated/controllers/<id>.ts`   | Un contrôleur Nest par workflow HTTP                         |
| `apps/api/src/generated/events.ts`             | Le catalogue des événements                                  |
| `apps/api/src/generated/index.ts`, `module.ts` | Ce que le moteur et Nest doivent connaître                   |
| `apps/api/src/generated/runtime.ts`            | `defineBlock`, les appels HTTP et la réponse JSON            |
| `apps/api/src/generated/versions.json`         | Ce qui a été généré, pour comparer à la prochaine génération |

Ces deux dossiers `generated/` sont effacés à chaque génération : on ne les modifie jamais à la
main. Le code écrit à la main va dans `apps/api/src/custom/`, que l'outil ne touche pas.

La commande branche aussi le projet, une seule fois : `packages/db/src/schema.ts`,
`apps/api/src/app.module.ts` et `apps/api/src/workflows/definitions.ts`. Si l'un de ces fichiers
n'a plus la forme attendue, elle s'arrête et dit lequel.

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

À chaque génération, chaque workflow est comparé à celui de `versions.json`.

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

Crée un vrai projet depuis le template, dans `../nocode-check-project`, y génère la boutique et
les définitions de `fixtures/operations` (un document par élément), migre, puis lance son check
complet avec `fixtures/boutique.test.ts`. Le projet a ses propres conteneurs, sur les ports 55432
et 56379 : l'infrastructure de la plateforme continue de tourner. Comptez quelques minutes ; à
lancer avant de fusionner un changement du générateur. Le dossier est supprimé à la fin, sauf avec
`--keep` ou en cas d'échec ; la commande suivante le supprime de toute façon.

## Blocs custom

```bash
pnpm --filter @repo/generator blocks <dossier du projet> <dossier de la définition>
```

Importe chaque fichier de `apps/api/src/custom/blocks` et écrit `blocks/<id>.json` : l'éditeur
construit son formulaire sans exécuter le code du projet.

## Limites

- Une ancienne version reste dans le code pour toujours : la retirer quand plus aucun run ne
  l'utilise (`draining`, `retired`) demande de lire la base du projet déployé.
- Les événements automatiques des tables (`orders.created`…) ne sont pas générés.
- Une erreur dans une expression TypeScript apparaît au `typecheck` du projet, dans le code généré.

| Fichier dans `src/` | Rôle                                             |
| ------------------- | ------------------------------------------------ |
| `generate.ts`       | L'ensemble : valide, compare, liste les fichiers |
| `workflow.ts`       | Une fonction de workflow                         |
| `controller.ts`     | Un contrôleur et le catalogue des événements     |
| `fields.ts`         | Les tables Drizzle et les schémas Zod            |
| `compare.ts`        | Ce qui casse les runs en cours                   |
| `read.ts`           | La lecture des documents                         |
| `wire.ts`           | Le branchement au projet                         |
| `runtime.ts`        | Le fichier copié dans chaque projet              |
| `cli.ts`            | Les commandes                                    |
