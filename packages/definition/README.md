# @repo/definition

Le format de la définition d'un projet no-code : ce que l'éditeur écrit et ce que le générateur lit. Il
ne dépend que de Zod, donc il fonctionne aussi dans le navigateur. Les choix sont expliqués dans
`docs/nocode/conception.md`, section 3.

Une définition est un ensemble de documents, un par élément :

```
project.json
apps/api.json
data/orders.json
events/order.created.json
workflows/create-order.json
blocks/send-invoice.json
```

L'exemple complet est dans `src/fixtures/boutique`.

```ts
import { parseDefinition, validateDefinition } from "@repo/definition";

const documents = { project, apps, tables, events, workflows, blocks };
validateDefinition(documents);
// [] si tout est bon, sinon : [{ document: "workflows/create-order", path, code, message }]
parseDefinition(documents);
// { issues, definition } : definition, les documents lus et typés, seulement si issues est vide
```

La validation se fait en deux temps. D'abord la forme de chaque document (`invalid_document`),
valeurs par défaut comprises : un défaut a le type de son champ (ni objet ni tableau pour un `json`)
et tient entre son `min` et son `max`, celui d'un enum est l'une de ses valeurs, et une colonne
requise ne peut pas avoir `null` pour défaut (une entrée ou un champ de payload le peut). Puis
l'ensemble, une fois toutes les formes correctes : références, `id`, tables, événements, place de
chaque opération, routes (deux workflows d'une application ne répondent pas à la même méthode sur le
même chemin, `same_route`), et applications (une seule principale, chaque module listé par une seule
application et présent dans un document, des ports différents). `parseDefinition` rend en plus les
documents lus, quand il n'y a aucun problème : le générateur s'en sert, et ne les relit pas
lui-même. `servingApp(apps, module)` donne l'application qui sert un module.

Le générateur a ses propres refus, qui tiennent au code qu'il écrit : des noms déjà pris ou
inutilisables, une route de la base, un événement modifié de façon incompatible, ce qu'une ancienne
version utilise encore (voir son README). Une définition valide ici peut donc encore être refusée à
la génération.

Les expressions (`{ "expr": "…" }`) ne sont pas analysées ici : le générateur signale celles qui ne
se lisent pas, et le `typecheck` du projet généré leurs erreurs de type.

| Fichier dans `src/` | Rôle                                                       |
| ------------------- | ---------------------------------------------------------- |
| `documents.ts`      | Les schémas des documents                                  |
| `steps.ts`          | Les opérations                                             |
| `fields.ts`         | Les types de champs et les noms                            |
| `values.ts`         | Les valeurs : littéral, `ref`, `expr`                      |
| `validate.ts`       | La validation d'une définition                             |
| `apps.ts`           | Les applications, les modules qu'elles servent, les routes |
| `check-workflow.ts` | Le contrôle d'un workflow avec le reste de la définition   |
