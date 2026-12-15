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
- **Les colonnes d'une table** : la fonction dont part chacune (`uuid`, `text`, `timestamp`), les
  valeurs d'un texte qui les liste (`text({ enum: ["paid", "sent"] })`, ou un `pgEnum` du même
  fichier ; une liste dans une constante reste du code), son `mode`
  (`timestamp({ mode: "string" })`) et si elle tient une liste (`.array()`) : ce qu'est une valeur de la colonne, que le tiroir d'une étape
  de base de données en tire.
- **L'identité d'un workflow**, dans son décorateur (ou l'objet que reçoit `defineWorkflow`) : slug,
  nom, version, déclencheur (la route d'un workflow HTTP, l'événement d'un autre), description, et
  ce qu'il déclare émettre et attendre ; et sa forme (`form` : `decorator` pour une classe
  `@Workflow`, `define` pour `defineWorkflow`, dont le type ne prend pas de description).
  - Le nom et la description sont une chaîne, ou un gabarit sans `${}` (sur une ou plusieurs
    lignes), leurs échappements lus comme JavaScript les lit. Dans une chaîne, ce sont ceux de JSON
    (`\n`, `\u0041`) avec son propre guillemet (`'it\'s'`), pas l'autre (`'a\"b'` est du code). Dans
    un gabarit, ce sont `\n`, `\t`, `\r`, `\\`, `` \` ``, `\$` et les guillemets, et une fin de
    ligne tapée (CRLF, CR) s'y lit `\n`.
  - `rollbackOnFailure` dit si un run qui échoue défait ce que ses étapes ont fait (absent : oui,
    comme le moteur).
  - `oneAtATime` dit si ses runs passent un par un (ADR 0031) : `true`, ou le chemin d'un champ de
    l'entrée ; absent, ils vont ensemble.
  - Un nom, une description, un `rollbackOnFailure` ou un `oneAtATime` écrits autrement (une constante, un autre
    échappement comme `\x41`, `\0` ou une ligne continuée) sont dans `asCode`, tels qu'écrits. Le
    rédacteur écrit par-dessus : une valeur tapée les remplace.
  - Écrits en raccourci (`{ rollbackOnFailure }`) ou en méthode, ou quand un `...defaults` ou une
    clé calculée écrits après eux, ou sans eux, peuvent les donner, ils sont aussi dans `asCode`,
    avec leur propriété entière (`...defaults`), et `inCodeOnly` les nomme : le rédacteur n'écrit
    pas par-dessus ceux-là.
  - `inputOf` vaut `event` pour un workflow qu'un événement lance, quand son entrée est le schéma de
    cet événement (`input: orderPaidEvent.schema`) et que son `trigger.event` le nomme
    (`orderPaidEvent.name`). Quand `trigger.event` est une chaîne, l'événement est pris pour celui
    dont l'entrée est le schéma : le lecteur ne connaît pas le nom des événements des autres
    fichiers. Un `...` ou une clé calculée écrits après `trigger`, `event` ou `input`, qui peuvent
    les donner, ôtent `inputOf`.
  - Pour une classe, `inputOf` demande aussi que le type que `run` donne à son entrée soit tiré de
    ce schéma : aucun, `unknown`, un type qui lit `typeof orderPaidEvent.schema`, ou un type que le
    fichier bâtit dessus (`Input`, `Context`). Un type écrit à la main (`interface Input { … }`,
    `{ order_id: string }`, `any`) ou importé d'un autre fichier ne l'est pas : tsc ne le lie pas à
    l'entrée. `defineWorkflow` type son `run` sur son entrée, et tsc le vérifie.
  - `inputOf` est le test du rédacteur pour changer l'événement (`startingEvent` de `read-file.ts`,
    `runFollows` de `event-schema.ts`).
  - `input` donne, champ par champ, une entrée qui est un schéma à lui : un `z.object({ … })` écrit
    dans ses réglages ou dans une constante de son fichier (`input: checkoutInput`). Le schéma
    d'un événement est dans l'événement.
- **Les champs d'un schéma zod** (`schema-fields.ts`, G3 du grand test), celui d'un événement
  (`schema`) et l'entrée à lui d'un workflow (`input`) : le type de chaque champ (texte, nombre,
  booléen, date, liste de valeurs, objet), tableau ou non, facultatif ou non (`.optional()`,
  `.default(…)`), et ses contraintes : le format d'un texte (`z.email()`, `z.uuid()`,
  `z.iso.datetime()`…), sa longueur et son motif, les bornes d'un nombre (incluses ou non), entier
  ou multiple, les dates « Après » et « Avant » d'une date (incluses,
  `.min(new Date("2026-01-01"))`, écrites telles quelles et vraies au calendrier), le nombre
  d'éléments d'un tableau et « Sans doublon » (`.refine((items) => new Set(items).size ===
  items.length)`, sur un tableau de textes, de nombres, de valeurs ou de booléens : `new Set` tient
  deux dates ou deux objets pour différents). Une autre méthode est une règle en code, nommée par
  la fonction qu'elle reçoit (`.refine(isWorkday)`) ou par son nom (`.trim()`), avec sa place ;
  après l'objet, elle porte sur l'ensemble. Une règle qui ne fait que vérifier, `.refine` ou
  `.superRefine`, donne aussi sa vérification (`check`) et le message d'un `.refine`, écrit en
  texte (`message`) ou autrement (`messageCode`). Les champs d'un objet le suivent, à plat, avec leur chemin
  (`items[]`). Un champ d'une autre sorte (union, littéral, record) a le type `code` et garde son
  zod ; un objet avec un `...`, refait (`.extend(…)`) ou tiré d'un nom qui ne vient pas de zod
  n'a pas de schéma : ses champs lus ne seraient pas tous.
- **Ce que deux runs feraient tous les deux** (`decidedWrites`, ADR 0031) : les écritures d'une table
  que le workflow décide d'après ce qu'il y a lu, dans une étape ou de l'une à l'autre. L'index suit
  les noms que reçoit ce qui est lu, jusqu'aux conditions. Il ne dit rien de ce qu'il ne lit pas :
  une requête écrite en code, une étape d'une fonction d'un autre fichier. `turnProblems` en fait un
  avertissement (`read-then-write`), pour un workflow HTTP sans `oneAtATime`.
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
- **Les valeurs des parties** (maquette V3-valeur) : ce qu'un Émettre envoie (`payload`), ce
  qu'une attente attend (`match`), la condition d'un Si (`test`), ce qu'une étape HTTP envoie
  (`request` : sa méthode, son adresse, ses en-têtes, son corps). Un Si dont la condition appelle
  une étape ou le moteur, même par un appel lu en code (une clé dynamique), a `calls` : le
  rédacteur ne la change pas, et la console la montre en lecture seule. Chaque valeur est une
  référence (`input.order_id`, `label?.body.id`, mais pas `undefined`, `NaN`, `Infinity` ni
  `globalThis`, `{ undefined }` en raccourci compris), une valeur fixe (une chaîne aux seuls
  échappements de JSON, `\'` au lieu de `\"` entre apostrophes ; un gabarit sans `${}` ni
  échappement ; un nombre, négatif compris, mais pas un BigInt ni `1e400` ; un booléen ; `null`)
  ou une expression ; un objet se lit champ par champ, ou reste du code quand il a un `...`, une
  méthode ou une clé calculée. Un commentaire entre une clé, ses deux-points et sa valeur n'est
  pas la valeur. En raccourci, l'adresse (`{ url }`) est une référence, et les en-têtes, le corps
  ou la correspondance sont du code (`{ code }`) ; une méthode écrite autrement qu'en chaîne
  (`{ method }`, `method: verb`) est donnée telle quelle (`methodCode`) ; des options qui ne sont
  pas un objet aussi : toute la requête pour `httpRequest(options)` (`request.code`), la
  correspondance pour `waitFor(event, options)` (`match.code`).
- **Les noms qu'une valeur peut lire** : `namesAt(text, offset)` donne, dans l'ordre du texte,
  l'entrée de `run` ou les noms qu'il en tire (`whole` pour l'entrée entière, pas pour un nom
  tiré d'elle), les paramètres des fonctions où l'on est, et ce que les blocs autour déclarent
  avant cet endroit (le résultat d'une étape, un événement attendu, l'élément ou le compteur d'une
  boucle, l'erreur d'un `catch`, une autre variable ou une classe, et une fonction déclarée
  n'importe où dans le bloc), avec le type écrit sur le nom d'un paramètre ou d'une variable
  (`total: number`) ; puis ce que le fichier importe et déclare à son niveau (`module`), ses types
  à part (`import type`, `type X` ou `type X as Y` entre accolades), lu comme le rédacteur le lit :
  un nom donné là, il le refuse pour une variable nouvelle. Un nom qu'un bloc déclare plus loin
  cache celui du même nom au-dehors, et un nom de la fonction celui du fichier ; un `var` déclaré à
  nouveau plus loin ne cache pas celui d'avant du même bloc, qui garde sa valeur jusque-là. Le `run`
  de `defineWorkflow` (une fonction ou une méthode) reçoit d'abord le contexte du moteur, puis
  l'entrée, et rien de ce qui l'entoure n'est lu, hors le fichier. Une étape en méthode voit ses
  paramètres et ce que son corps déclare avant cet endroit, pas ce que `run` déclare ; puis le
  fichier.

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
(ADR 0019, révisé le 25 novembre 2026), ou la raison de son refus, en français. Il ne lève jamais
d'erreur : une erreur imprévue du rédacteur devient un refus. `applyChanges(text, changes)` les
applique.

```ts
import { applyChanges, editWorkflow } from "@repo/element-index";

const result = editWorkflow(path, text, { kind: "attempts", at: step.at.from, attempts: 5 });
if ("refused" in result) show(result.refused);
else save(applyChanges(text, result.changes));
```

La partie est désignée par le début de sa place dans le plan (`at.from`), lu dans ce même texte.
Avec `undo: true`, c'est l'étape qui la défait, à qui le lecteur donne la même place : ses réglages
sont ceux de son propre `@Step`, et la renommer renomme sa méthode et le `undo: "…"` qui la nomme ;
on ne la retire pas et on n'ajoute rien après elle ici.

Les modifications (`Edit`) :

- les réglages : `attempts`, `backoff` et `on-failure` d'une étape (dans son `@Step`, ou le
  troisième argument de `step()`), `duration` d'un Dormir, `timeout` d'une attente, `failure` d'un
  Échouer, `scope` d'un Défaire. Une option sans valeur part, et l'objet avec sa dernière option.
  Pour `failure`, seuls le code ou le message donnés s'écrivent : un message écrit en code reste ;
- `rename` : la méthode d'une étape, ses appels et le `undo: "…"` des `@Step` qui la nomme (pas une
  propriété `undo` des données qu'une étape rend) ; ou la clé d'une étape écrite sur place, d'un
  groupe, d'un Dormir, d'une attente ;
- `remove` ;
- `insert` d'une nouvelle partie (`NewPart` : une étape de code ou HTTP, un Dormir, une attente, un
  Émettre, un Échouer, un groupe, un Si, un Essayer, un Pour chaque) à une place (`PartPlace`) :
  `{ after }` après une partie ; `{ first: "run" }` en tête de `run` ; `{ first, branch }` en tête
  d'un bloc d'une partie (`try`, `catch`, `finally`, `then`, `else`), créé s'il manque ;
  `{ last: "run" }` à la fin de `run`, avant le return ou l'échec qui le termine ;
- les réglages du workflow (`WorkflowEdit`), le workflow désigné par sa place parmi ceux de son
  fichier, à partir de 0. Le slug ne change pas : les runs en cours et le journal connaissent le
  workflow par lui. La route non plus : dans une app générée, `route` ne fait que la dire à l'API
  d'admin, et c'est le contrôleur de son module qui la sert.
  - `workflow-name`, écrit en chaîne, sans les espaces qui l'entourent ;
  - `workflow-description`, sans les fins de ligne et les espaces qui la finissent : en chaîne sur
    une ligne, en gabarit sur plusieurs (`` ` ``, `${` et `\` échappés), retirée vide ;
  - `workflow-rollback`, qui retire l'option pour oui (le défaut du moteur), ou l'écrit `true` quand
    un `...` ou une clé calculée écrits avant elle la donneraient une fois retirée, et écrit `false`
    pour non ;
  - `workflow-event`, le nouvel événement qui lance le workflow. L'entrée doit être le schéma de
    l'ancien (`input: old.schema`) ; quand `trigger.event` est une chaîne, l'ancien est celui dont
    l'entrée est le schéma. `trigger.event` devient `newEvent.name`, au lieu de `old.name` ou du nom
    écrit en chaîne. `old.schema` devient `newEvent.schema` partout où ce workflow le lit, et dans
    les types que le fichier déclare dessus à son niveau, exportés ou non
    (`type Input = z.output<typeof old.schema>`, une interface). Le code du fichier bâti à son tour
    sur ces types (des types, des interfaces, des fonctions, des constantes, des classes qui lisent
    `Input`, dans n'importe quel ordre) change de type avec eux, tel qu'il est écrit, comme la
    classe du workflow et ce qui la lit. Quand l'entrée est déjà le schéma du nouveau, seul
    `trigger.event` change ; quand celui-ci nomme déjà le nouveau (`newEvent.name`, même importé par
    un autre chemin), rien ne change ;
  - l'import de `workflow-event` : quand plus rien ne lit l'ancien événement, le nouveau prend sa
    place, dans ses accolades quand elles importent du module du nouveau, ou sur sa ligne quand il y
    était seul et qu'aucun autre import de ce module n'a d'accolades. Sinon le nouveau s'ajoute,
    dans les accolades qui importent déjà de son module s'il y en a, et l'ancien part quand plus
    rien ne le lit ;
- les valeurs (`ValueEdit`, une `ValueInput` : `{ reference }`, `{ fixed }` ou `{ expression }`) :
  `condition` d'un Si ; `field` de ce qu'un Émettre envoie, de ce qu'une attente attend, des
  en-têtes ou du corps d'une étape HTTP, posé, ajouté (avec son objet s'il manque) ou retiré (avec
  son objet quand c'est le dernier, mais ce qu'un Émettre envoie reste `{}`) ; `request` : la
  méthode et l'adresse d'une étape HTTP. Un champ au nom qui n'est pas un identifiant s'écrit entre
  guillemets (`"Idempotency-Key"`), un raccourci `{ item }` devient `item: …`, comme `{ method,
  url }`. Un champ se trouve par sa clé telle qu'écrite (`" id"`), et sa nouvelle valeur va après
  le commentaire qui suit ses deux-points. Une propriété seule sur ses lignes, un champ comme une
  option des réglages, part avec elles et ses propres commentaires ; ceux des autres restent. Dans
  un objet sur plusieurs lignes, une propriété ajoutée après la dernière va sous les commentaires
  qui finissent la ligne de celle-ci, qui restent avec elle.

Le rédacteur écrit au retrait de la place, et le reste du fichier ne bouge pas. En tête d'un bloc
dont la ligne d'ouverture finit par un commentaire `//`, il écrit sous elle : le commentaire reste
sur la ligne de l'accolade. La console fait ensuite formater tout le fichier par l'API, comme son
projet.

Il lit le fichier une fois, avec le lecteur (`workflowsIn` de `read-file.ts`, qui lui donne de
chaque workflow sa classe, son `run`, ses méthodes et les réglages de ses `@Step`). `edit.ts` garde
les types, `applyChanges`, et `editWorkflow`, qui répartit chaque modification puis passe ses
changements à la garde (`guarded`) : `edit-options.ts` (les réglages), `edit-rename.ts`,
`edit-remove.ts`, `edit-insert.ts`, `edit-values.ts` (les valeurs), `edit-workflow.ts` (les réglages
du workflow lui-même, avec `event-schema.ts`, qu'il partage avec le lecteur : ce que le fichier
bâtit sur le schéma d'un événement), avec `edit-names.ts` (les noms libres) et `edit-imports.ts`
(les imports). `edit-writer.ts` porte le texte, les changements, les lignes avec leurs commentaires,
et les vérifications de ce qu'on tape. `scope.ts` donne les noms d'un endroit : à la console
(`namesAt`), et au rédacteur, qui y vérifie chaque référence.

Retirer une partie emporte les commentaires juste au-dessus d'elle et celui qui la suit sur sa
ligne, les méthodes d'étapes que plus rien n'appelle (avec leur commentaire) et ce qui les défait,
et les noms importés que plus rien ne lit. Un nom lu en raccourci (`{ label }`) compte comme lu ;
le nom par défaut d'un import reste (`import dayjs from "dayjs"`) ; un import écrit sur plusieurs
lignes part en entier.

Le rédacteur refuse, avec sa raison :

- une partie qui n'est plus là où le plan la lisait ; un bloc de code, ou une partie prise dans une
  autre expression ; retirer ce qui déclare un nom que le code lit plus loin, même en raccourci ;
- un nom qui n'est pas un identifiant ou qui est un mot réservé ; pour une méthode, un nom qu'un
  membre de la classe a déjà (une méthode, un champ, un champ que le constructeur injecte,
  `constructor`) ; pour une variable (la clé d'une attente, l'élément d'un Pour chaque), un nom que
  le fichier importe ou déclare à son niveau, une énumération aussi (pas ce que déclarent les
  fonctions de ses constantes, méthodes ou fonctions fléchées : leurs paramètres, leurs variables),
  que la partie importe, ou qu'une variable visible à cet endroit a déjà (pas le paramètre d'une
  fonction de `run` qui ne l'entoure pas : d'une méthode d'une constante, d'un rappel dans la liste
  d'une boucle) ;
- une clé vide, avec des guillemets ou une barre oblique inverse, avec un point ou qui finit par un
  numéro (`#2`), que le moteur ajoute lui-même et qui la ferait prendre la clé complète d'une
  autre partie ; à l'ajout (un Dormir, un groupe, une attente, une étape en méthode) comme au
  renommage, une clé qu'une autre partie du même bloc de clés a déjà (le moteur numéroterait l'une
  d'elles à nouveau : seul un groupe en ouvre un, pas un Essayer, un Si ou un Pour chaque) ; au
  renommage, une clé écrite en code (un gabarit), l'étape d'une fonction ou une étape qui a sa
  propre `key` ;
- une condition, une liste ou une valeur avec laquelle le run continue qui ne se lit pas comme une
  seule expression ;
- un nombre d'essais qui n'est pas un entier d'au moins 1, une durée que le moteur ne prendrait pas
  (`500ms`, `1.5s`, `10m`, `2h`, `7d`, jusqu'à `36500d`), un code d'échec hors de 100 à 599, un
  Échouer à qui l'on ne donne ni code ni message, une méthode HTTP autre que GET, POST, PUT,
  PATCH, DELETE, HEAD ou OPTIONS, un en-tête ajouté au nom que `fetch` refuserait
  (`Content Type`) : un en-tête déjà écrit se pose et se retire, quel que soit son nom ;
- le réglage d'une autre sorte de partie, ou de l'étape d'une fonction (il est dans son fichier) ;
  une option écrite en raccourci (`{ attempts }`), ou des options qui ne sont pas un objet ;
- une étape en méthode dans un `defineWorkflow` ; une partie après un return ou un échec, ou
  après un bloc de code qui finit par l'un d'eux, un `break` ou un `continue`, qui ne
  s'exécuterait jamais ; une branche que la partie n'a pas (`catch` pour un Si, `else` pour un
  Essayer, une branche quelconque pour un groupe ou un Pour chaque) ; retirer l'étape qui en
  défait une autre, ou ajouter après elle ;
- un nom à importer que le fichier importe déjà d'ailleurs, ou comme type seulement (un `type x`
  dans des accolades devient une valeur), ou qu'il déclare lui-même ;
- une référence qui n'est pas un nom suivi de ses champs, lue comme le lecteur la lit (`NaN` n'en
  est pas une), ou dont le nom n'est pas connu là où va la valeur (déclaré plus loin, même par un
  bloc qui cache ainsi un nom du dehors, ou dans `run` pour une étape en méthode) ; un nombre qui
  ne s'écrit pas (`NaN`) ; un champ sans nom, ou au nom sur plusieurs lignes ; un objet ou des
  options qui ne sont pas écrits champ par champ (un raccourci `{ headers }`, `body: order`,
  `httpRequest(options)`) ; une requête sans méthode ni adresse, ou à une étape qui n'est pas un
  appel HTTP ; une condition ou une valeur qui appelle une étape ou le moteur (l'appel partirait
  avec elle) ;
- pour les réglages d'un workflow :
  - un workflow qui n'est plus dans le fichier ; des réglages qui ne sont pas l'objet que lit le
    lecteur (une constante, un appel) ;
  - un nom vide ou sur plusieurs lignes ; une documentation dans `defineWorkflow`, dont le type n'en
    prend pas ;
  - un réglage écrit en raccourci ou en méthode, ou qu'un `...` ou une clé calculée peut donner ;
    une documentation effacée qu'un `...` ou une clé calculée écrits avant elle donneraient alors ;
  - un événement pour un workflow qu'un événement ne lance pas ; un `trigger.event` qui n'est ni
    `old.name` ni une chaîne (une constante, un espace de noms, un raccourci), ou que, comme son
    `trigger`, un `...` ou une clé calculée écrits après lui peuvent donner ;
  - une entrée qui n'est pas le schéma de l'ancien événement (un schéma à elle, qui reste tel qu'il
    est écrit, celui d'un autre événement, aucune), ou qu'un `...` ou une clé calculée écrits après
    elle peuvent donner ;
  - le `run` d'une classe qui type son entrée autrement que sur ce schéma, à la main ou d'un autre
    fichier, que tsc ne lie pas à l'entrée (« Le type que run donne à son entrée n'est pas tiré du
    schéma de son événement : … ») ;
  - un autre workflow du fichier qui lit l'ancien événement, la classe de ce workflow, ou le code du
    fichier bâti sur le schéma de l'ancien ou sur cette classe (types, interfaces, fonctions,
    constantes, même déstructurées, classes) : il lirait le mauvais événement, ou un type qui change
    sous lui, et le refus dit s'il lit l'événement ou seulement ce qui est bâti dessus ;
  - du code du fichier hors des workflows qui lit l'ancien événement, autrement que par `old.schema`
    dans un type que le fichier bâtit dessus ;
  - un workflow qui lit encore l'ancien événement lui-même (`waitFor(old)`, `emit(old, …)`) et son
    schéma en valeur ailleurs que dans son entrée (`old.schema.parse(…)`) : ce schéma peut y être
    celui de l'ancien, et tsc ne le vérifie pas (« Ce workflow lit aussi l'ancien événement et son
    schéma : changez-le dans la vue Code. »). Un type lu dessus (`typeof old.schema`) suit : tsc dit
    alors ce qui ne va plus ;
  - un nouvel événement au nom d'un autre que le fichier importe d'ailleurs, ou d'une variable de ce
    workflow (une constante, un paramètre, d'une étape aussi) là où il lit le schéma de l'ancien,
    qui prendrait cette lecture ;
- enfin, des changements qui se chevauchent, ou qui laisseraient au texte plus d'erreurs de
  lecture qu'il n'en avait.

Le plan garde aussi, dans `asCode`, le texte d'un réglage écrit autrement que le littéral qu'il lit
(une constante, un nombre de millisecondes, un gabarit, une variable) : les essais et le délai
d'une étape, la durée d'un Dormir, le délai d'une attente, le code et le message d'un Échouer.

**Les contraintes d'un champ zod** (`edit-schema.ts`, G3 du grand test) :
la modification `constraints` d'`editWorkflow` écrit dans le zod d'un champ, tel que
`schema-fields.ts` le lit, les contraintes que donne le popover « Contraintes · champ »
(`constraintsOf(field)` donne celles du champ lu), dans un fichier d'événement comme de workflow ;
`editFieldConstraints(path, text, { at, code, constraints })` rend aussi le zod du champ après
elle. Il rejoue le lecteur méthode par méthode pour savoir laquelle dit quelle
contrainte, et ne change que celles dont la valeur change : un message (`.min(1, "Au moins un")`),
une règle en code, l'ordre et les lignes restent. Une contrainte nouvelle va après les autres,
avant `.array()`, `.optional()`, `.default(…)`, `.describe(…)` et ce qui change le type. Comme zod
4 (4.6.7), un format s'écrit par son constructeur (`z.email()`, `z.iso.date()`, `z.ipv4()` pour
une adresse IP), un entier par `z.int()` (`.int()` sur un `z.coerce.number()`, que zod n'a pas en
entier), une borne dans la méthode que le code emploie déjà (`.gte`, `.gt`), une borne stricte à
zéro par `.positive()` ou `.negative()`, une date par `.min(new Date("…"))` ou
`.max(new Date("…"))` (zod n'a qu'elles, incluses). « Sans doublon », que zod n'a pas, s'écrit
`.refine((items) => new Set(items).size === items.length, "Expected no duplicates")` à la fin du
tableau, et s'en va avec chacun de ses `.refine` de cette forme. Il refuse, avec sa raison, des
contraintes qu'aucun code ne tient (un minimum au-delà du maximum, une longueur négative, un motif
qui n'est pas une expression régulière, une date qui n'est pas 2026-01-31 ou
2026-01-31T09:00:00Z, « Après » au-delà d'« Avant »…), une contrainte que le type n'a pas (« Sans
doublon » sur des dates ou des objets), et ce qu'il n'écrit pas : un champ en code, `z.optional(…)`, un format sur `z.coerce`, `z.int32()` ou `z.uint32()` rendus non entiers
(ils bornent aussi le nombre), des valeurs qui ne sont pas écrites telles quelles, un champ dont le
code a changé depuis sa lecture.

**Les champs d'un schéma zod** (`edit-fields.ts`, G3, le formulaire d'un événement) : les
modifications `field-*` d'`editWorkflow` ajoutent un champ (un texte, `z.string()`, après les
autres, au schéma d'un événement du fichier ou à l'entrée d'un workflow, dans ses réglages ou dans
une constante du fichier ; `field-add-in` l'ajoute à l'objet que tient un champ, ou dont il tient
un tableau, écrit de l'une ou l'autre façon), le renomment (sa clé seule, entre guillemets quand ce
n'est pas un identifiant), lui donnent un autre type (« objet » : `z.object({})`), en font un
tableau ou un champ facultatif, ou le retirent. Un objet ne prend un autre type que sans champ : les
siens partiraient avec lui. Un autre type change le constructeur, et les contraintes de l'ancien
s'en vont ; le
tableau, `.optional()` et la documentation restent, « Sans doublon » aussi tant que le nouveau
type est un texte, un nombre, une liste de valeurs ou un booléen. `.array()` va après les
contraintes, avant `.optional()`, un défaut et la documentation ; `.optional()`, avant la documentation qui finit le
champ. Il refuse ce que le changement laisserait faux et ce qu'il n'écrit pas : un nom pris, vide,
ou `__proto__` ; un autre type pour un champ qui a des règles en code ou un défaut, pour un objet
qui a des champs ou `z.coerce` ; un champ qui a un défaut fait tableau ou défait ; un tableau qui a
des règles en code défait ; un champ qu'un défaut laisse facultatif ; un champ ajouté à ce qui
n'est pas un objet lu champ par champ. Renommer un champ ne change pas le code qui le
lit : tsc le montre.

**La documentation d'un champ** : le lecteur la lit dans `.describe("…")`, la dernière, comme zod
la garde, celle de ce que tient un tableau comprise (`description`), et donne le code de celle qui
n'est pas un texte (`descriptionCode`). `field-describe` change le texte de celle qu'il a, à sa
place, ou en écrit une à la fin de son zod, après la façon dont il est donné, sur une ligne à elle
quand la chaîne a les siennes ; un texte sur plusieurs lignes s'écrit en gabarit, comme la
documentation d'un workflow. Vide, elle s'en va, avec celle de ce que tient le tableau. Il refuse
celle que le code donne autrement qu'en texte : une constante, `.meta(…)`.

**Les règles en code** (`edit-rules.ts`, G3, « Contraintes en code ») : `rule-add` écrit un
`.refine(vérification, "message")` (sans message quand il est vide) à la fin du zod d'un champ, ou
du schéma sur l'ensemble de ses champs, avant la façon dont il est donné et sa documentation, sur
sa ligne quand la chaîne a les siennes ; sur un tableau, il vérifie le tableau. Une règle se nomme
par sa place, depuis son point, et son code lu. `rule-check` change sa vérification à sa place, son
message gardé ; `rule-message` écrit, change ou retire le message d'un `.refine` ; `rule-remove` la
retire avec sa ligne. Il ne change que les règles qui vérifient : une règle qui change la valeur
(`.trim()`, `.transform(…)`) reste à la vue Code, car le code qui la suit reçoit ce qu'elle rend.
Il refuse une vérification qui ne se lit pas comme une expression, un message écrit en code ou
celui d'un `.superRefine` (il dit ses messages dans son code), et une règle dont le code a changé.

## Ce qu'il ne lit pas encore

Le détail des opérations dans une étape (le Drizzle d'une lecture ou d'une écriture) : il viendra
avec l'allègement du code (conception, section 3), lecteur et générateur ensemble. Les types de
données (`.type.ts`) viendront avec eux.

## Tests

`round-trip.test.ts` génère tous les exemples du générateur, les relit, et compare ce qu'il trouve à
leur définition.

`edit-round-trip.test.ts` fait, sur chaque workflow de la démo et des exemples du générateur :
les essais de chaque étape (hors fonctions), le renommage de chaque partie qui a un nom, la
suppression de chaque partie qui n'est pas du code, un Dormir ajouté après chaque partie et en tête
de chacun de ses blocs, un Dormir en tête et à la fin du `run` du premier workflow du fichier, et
une étape, une étape HTTP et une attente ajoutées après la première étape en méthode d'un workflow
écrit en classe. Pour les valeurs, sur chaque partie à toute profondeur (l'étape qui en défait
une autre, désignée par `undo: true` comme le fait la console, les étapes écrites sur place, les
parties d'une condition et celles d'un `return` comprises) : chaque valeur réécrite telle qu'elle
est lue (la condition, chaque champ des données, de la correspondance, des en-têtes et du corps,
l'adresse, la méthode) laisse le plan tel qu'il était, une valeur fixe comparée par ce qu'elle
vaut ; une référence n'est jamais refusée, une autre valeur seulement parce qu'elle appelle une
étape. Puis la condition de chaque Si mise à `true`, le premier champ posé, le dernier retiré et
un champ ajouté de chaque objet écrit champ par champ, la méthode et l'adresse de chaque étape
HTTP : les commentaires du fichier restent tous, un retrait pouvant seulement en ôter. Dans les
deux passes, chaque sorte de valeur (hors les en-têtes, que la démo n'a pas) s'écrit au moins une
fois sur chaque corpus. Un refus doit avoir une raison attendue (un nom lu plus loin, l'étape d'une
fonction, une valeur qui appelle une étape, un objet ou des options écrits en code…), jamais un
échec du rédacteur. Sinon, relu après le formateur, le plan a ce changement et rien d'autre (les
nœuds entiers, leurs places à part). Le texte du rédacteur a autant d'erreurs de lecture qu'avant ;
un Dormir ajouté, comme les essais dans un décorateur, est déjà écrit comme le formateur l'écrit ;
une suppression ne laisse aucun nom lu sans son import ou sa déclaration ; un ajout après un return
ou un échec est refusé. `edit.test.ts` essaie un à un les autres réglages, les autres sortes de
parties et les refus, `values.test.ts` et `edit-values.test.ts` les valeurs, les noms d'un endroit
et leurs refus, `edit-workflow.test.ts` les réglages d'un workflow, ce que le lecteur en lit, et
leurs refus. Les trois tests du corpus, et ceux des valeurs pour la démo, prennent leurs fichiers
dans `test-corpus.ts`.
