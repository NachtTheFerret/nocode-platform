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
- **Un workflow écrit en code ordinaire** (ADR 0023) : une méthode `@Step` est une étape, avec les
  réglages de son décorateur, sa méthode `undo` et le lieu de sa méthode ; une fonction injectée
  (`this.invoices.send(…)`, dont le type vient d'un fichier `.function.ts`) est une étape de
  fonction ; `step`, `sleep`, `waitFor`, `emit`, `rollback` et `group`, importés de
  `@repo/workflow`, ont leurs nœuds ; un `try` ordinaire est un Essayer sans clé. Les clés sont
  celles du moteur, numérotées quand elles reviennent.
- **Ce que seul le projet sait** : `resolveWorkflow` nomme un événement passé par sa définition et le
  slug d'une fonction, pour l'index d'une branche comme pour la console, avec les éléments de l'API.
- **Les lignes de chaque partie**, pour les cadres des étapes et les points d'arrêt.

Le lecteur est Lezer (`@lezer/javascript`), celui de l'éditeur de code : il lit aussi du code à moitié
tapé.

## Ce qu'il signale

Pour un fichier : un slug ou un nom d'événement qui n'est pas écrit tel quel, un fichier dont le
suffixe annonce un élément qu'il ne déclare pas. Pour le projet : le même workflow deux fois dans la
même version, le même événement ou la même table deux fois, un déclencheur qui ne vise aucun
événement, une classe `@Workflow` qu'aucun module n'enregistre, et un décorateur qui ne dit pas ce
que son code émet ou attend.

Pour un workflow, ce que le moteur ne peut pas voir (ADR 0023) : un effet hors étape dans `run`
(rejoué à chaque reprise), un état écrit sur `this` (la classe sert à tous ses runs), une étape non
attendue ou dans un `Promise.all` (une étape à la fois), un `undo` inconnu, `rollback()` hors d'un
`catch`, `@Step` hors d'une méthode, une pause ou une attente dans une étape. Et en avertissement :
un service appelé dans `run`, une étape dans une étape, `instanceof` dans un `catch` (au rejeu,
l'erreur n'est plus de sa classe), une écriture hors transaction, un appel HTTP dans une transaction.

## Ce qu'il écrit

`editWorkflow(path, text, edit)` donne les changements du texte d'une modification visuelle
(ADR 0019, révisé le 25 novembre 2026), ou la raison de son refus, en français ;
`applyChanges(text, changes)` les applique.

```ts
import { applyChanges, editWorkflow } from "@repo/element-index";

const result = editWorkflow(path, text, { kind: "attempts", at: step.at.from, attempts: 5 });
if ("refused" in result) show(result.refused);
else save(applyChanges(text, result.changes));
```

La partie est désignée par le début de sa place dans le plan (`at.from`), lu dans ce même texte. Les
modifications : `attempts`, `backoff`, `on-failure`, `duration`, `timeout`, `failure`, `scope`,
`rename`, `remove`, et `insert` d'une nouvelle partie après une autre ou en tête d'un bloc. Le reste
du fichier ne bouge pas ; l'API le formate ensuite comme son projet.

## Ce qu'il ne lit pas encore

Le détail des opérations dans une étape (le Drizzle d'une lecture ou d'une écriture) : il viendra
avec l'allègement du code (conception, section 3), lecteur et générateur ensemble. Les types de
données (`.type.ts`) viendront avec eux.

## Tests

`round-trip.test.ts` génère tous les exemples du générateur, les relit, et compare ce qu'il trouve à
leur définition.

`edit-round-trip.test.ts` fait, sur chaque workflow de la démo et des exemples du générateur, un
réglage, un renommage, une suppression et un ajout à chaque partie, et vérifie que le plan relu a ce
changement et rien d'autre.
