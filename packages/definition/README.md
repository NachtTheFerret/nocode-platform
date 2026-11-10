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
import { validateDefinition } from "@repo/definition";

const issues = validateDefinition({ project, apps, tables, events, workflows, blocks });
// [] si tout est bon, sinon : { document: "workflows/create-order", path, code, message }
```

La validation se fait en deux temps : la forme de chaque document (`invalid_document`), puis
l'ensemble, une fois toutes les formes correctes : références, `id`, tables, événements, place de
chaque opération, et applications (une seule principale, un module par application, des ports
différents). `servingApp(apps, module)` donne l'application qui sert un module.

Les expressions (`{ "expr": "…" }`) ne sont pas analysées ici : `tsc` les vérifiera à la génération.

| Fichier dans `src/` | Rôle                                                     |
| ------------------- | -------------------------------------------------------- |
| `documents.ts`      | Les schémas des documents                                |
| `steps.ts`          | Les opérations                                           |
| `fields.ts`         | Les types de champs et les noms                          |
| `values.ts`         | Les valeurs : littéral, `ref`, `expr`                    |
| `validate.ts`       | La validation d'une définition                           |
| `apps.ts`           | Les applications et les modules qu'elles servent         |
| `check-workflow.ts` | Le contrôle d'un workflow avec le reste de la définition |
