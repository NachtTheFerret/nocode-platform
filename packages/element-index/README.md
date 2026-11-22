# @repo/element-index

Lit le code TypeScript d'un projet sans l'exécuter, et dit ce qu'il contient : ses workflows, ses
fonctions, ses événements et ses tables (ADR 0020). Le serveur d'exécution s'en sert pour l'index de
toute une branche, et la console pour relire un fichier pendant qu'on le modifie : le paquet ne
dépend pas de Node.

```ts
import { combine, indexProject, readFile } from "@repo/element-index";

const index = indexProject([{ path: "apps/api/src/orders/ship-order.workflow.ts", text }]);
// Les fichiers de la branche, relus un par un, puis les brouillons par-dessus :
const withDrafts = combine([...branchFiles, readFile(draft.path, draft.text)]);
```

## Ce qu'il lit

- **Un élément par son suffixe**, dans n'importe quel dossier : `.workflow.ts` (une classe
  `@Workflow`, ou `defineWorkflow`), `.function.ts` (`@WorkflowFunction`), `.event.ts`
  (`defineEvent`), `.table.ts` (`snakeCase.table` ou `pgTable`). Les `*.module.ts` disent quelles
  classes leur module enregistre.
- **L'identité d'un workflow**, dans son décorateur : slug, nom, version, déclencheur (la route
  d'un workflow HTTP, l'événement d'un autre), description, et ce qu'il déclare émettre et attendre.
- **Le plan d'un workflow**, dans l'ordre de son code : chaque appel au contexte (`step`, `sleep`,
  `waitFor`, `emit`, `try`, `rollback`) avec sa clé telle que le journal la garde
  (`shipping.try.label`, `undo:shipping.try.label.cancel_label`, `survey.*.ask` dans une boucle), ce
  que fait chaque étape (un appel HTTP, une fonction, une transaction, du code), les conditions, les
  boucles, les échecs (`WorkflowError`) et la réponse. Le reste est du code, avec ses lignes.
- **Les lignes de chaque partie**, pour les cadres des étapes et les points d'arrêt.

Le lecteur est Lezer (`@lezer/javascript`), celui de l'éditeur de code : il lit aussi du code à moitié
tapé.

## Ce qu'il signale

Pour un fichier : un slug ou un nom d'événement qui n'est pas écrit tel quel, un fichier dont le
suffixe annonce un élément qu'il ne déclare pas. Pour le projet : le même workflow deux fois dans la
même version, le même événement ou la même table deux fois, un déclencheur qui ne vise aucun
événement, une classe `@Workflow` qu'aucun module n'enregistre, et un décorateur qui ne dit pas ce
que son code émet ou attend.

## Ce qu'il ne lit pas encore

Le détail des opérations dans une étape (le Drizzle d'une lecture ou d'une écriture) : il viendra
avec l'allègement du code (conception, section 3), lecteur et générateur ensemble. Les types de
données (`.type.ts`) viendront avec eux.

## Tests

`round-trip.test.ts` génère tous les exemples du générateur, les relit, et compare ce qu'il trouve à
leur définition.
