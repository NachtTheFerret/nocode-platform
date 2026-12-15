# 0019. L'éditeur : le TypeScript comme seule source, le dépôt git comme référence

Date : 13 novembre 2026. Statut : accepté, complété et en partie remplacé par l'ADR 0020 (environnements, exécuteur, suffixes de fichier, fonctions à la place des blocs). « Docker sans clé de la maison » est abandonné.

## Contexte

La phase 3 de la conception arrive à l'éditeur de workflows (étapes 6 et 7). Cinq propositions de
maquettes ont été dessinées : A la pile, B le canevas, C l'organigramme, D le récit, E le texte et la
pile. Le propriétaire les a annotées le 13 novembre 2026, puis on en a discuté.

Cette discussion change plusieurs choix de la conception :

- le format de définition en JSON ;
- la génération locale dans un dossier ;
- la notion de module propre à l'outil.

Les décisions sur le moteur tiennent : un moteur maison, Postgres source de vérité, BullMQ seulement
pour le réveil, les tables `wf`.

## Décision

### Le TypeScript est la seule source

- **Plus de définition en JSON.** Le code du projet est la définition. L'outil lit le TypeScript pour
  dessiner, et le réécrit après une modification visuelle. Les schémas Zod de `packages/definition`
  restent le modèle en mémoire de l'éditeur ; ils ne sont plus écrits sur disque. _Révisé le 25
  novembre 2026 : l'outil n'écrit que de petits changements du texte, voir la révision en fin
  d'ADR._
- **Le style.** Impératif, avec des décorateurs par défaut : une classe `@Workflow({ … })` qui
  implémente `WorkflowRun`, comme le générateur l'écrit déjà. Dans le corps : `const product = await
  ctx.step(…)`, de vrais `if`, `try` et `for`.
- **Les dossiers.** La notion de « module » de l'outil disparaît : ce sont des dossiers. Les modules
  NestJS restent dans les dossiers qui en ont besoin, puisque l'injection de dépendances passe par
  eux.
- **L'identité d'un élément** est le `slug` écrit dans son décorateur (le nom, pour un événement ou une table), pas le chemin de son fichier.
  Déplacer un fichier ne lui fait perdre ni ses brouillons ni ses runs.
- **La découverte est statique**, comme celle de NestJS : une classe décorée, enregistrée dans les
  `providers` d'un module. L'outil n'exécute jamais le projet pour trouver ses éléments, et ne voit
  donc que ce que l'application lance.
- **Un sous-ensemble connu** : étape, Si, Essayer, Pour chaque, appel de fonction ou de workflow. Le
  reste s'affiche en blocs de code opaques, modifiables dans la vue Code.
- **La réécriture reste simple.** Le fichier entier est réimprimé depuis le modèle, puis formaté avec
  la version du formateur du projet. Un commentaire suit l'étape qui vient après lui ; un bloc opaque
  est recopié tel quel. Il n'y a pas de rédacteur ciblé. _Révisé le 25 novembre 2026 : des
  modifications ciblées du texte, voir la révision en fin d'ADR._
- **Les règles de durabilité** sont un lint. Dans un workflow durable, il interdit `Date.now()`,
  `Math.random()` et l'appel d'un service injecté en dehors d'un `ctx.step`. Il signale aussi les
  `ctx.step` cachés dans un utilitaire, invisibles dans l'organigramme.

### Les fonctions et les appels de workflows

- **Une fonction** se comporte comme un workflow, mais sans déclencheur, sans journal et sans version :
  une classe, un décorateur et une méthode `run`. Le nom du décorateur reste à choisir, puisque
  `@Function` masquerait le `Function` de JavaScript.
  - Appelée depuis un workflow, elle compte pour une étape : son résultat est journalisé, et elle est
    réessayée en bloc.
  - À l'intérieur, attendre, dormir et émettre sont interdits.
- **Un appel de workflow** prend l'une de deux formes :
  - « lancer sans attendre », qui revient à émettre un événement ;
  - « lancer et attendre » : le parent dort jusqu'à la fin de l'enfant. C'est un ajout au moteur.

  Un workflow HTTP n'attend pas un workflow durable, et les cycles sont refusés. Changer l'entrée d'un
  workflow appelé casse ceux qui l'appellent.

### Le dépôt git est la référence

- **Le dépôt du projet fait foi pour le code commité.** L'utilisateur donne une URL et un jeton, chez
  n'importe quel hébergeur, et l'outil fait du git ordinaire. Il n'y a ni serveur git maison, ni API
  GitHub ou GitLab pour l'instant. _Révisé le 15 décembre 2026 : le code que l'outil a
  écrit se met à jour par une demande de fusion (ADR 0030)._
- **Pas d'agent sur le poste du développeur, et pas de dossier relié.** Les développeurs travaillent
  avec git, ou dans l'éditeur. Ce qu'ils n'ont pas poussé, l'outil ne le voit pas, et c'est voulu.
- **Les brouillons** vivent dans la base de l'outil, par branche et par fichier, et s'enregistrent tout
  seuls.
  - Un verrou souple prévient quand quelqu'un d'autre modifie le même fichier.
  - Les brouillons d'une branche disparue sont listés à part, avec « Déplacer vers… » et
    « Abandonner ».
- **Pas de « Publier ».** Une fenêtre « Changements » liste les fichiers modifiés de la branche avec
  leur diff. On coche ce qu'on veut, on écrit un message, puis on commite. La validation tourne là.
  - Le commit n'est jamais automatique ; des automatismes pourront venir plus tard.
  - L'auteur du commit est la personne connectée à l'outil.
- **Les branches.**
  - Chaque environnement a une branche par défaut, Local compris (par exemple `dev`).
  - Chacun choisit sa branche de travail sans casser ce lien.
  - Les branches et les environnements protégés sont en lecture seule dans l'outil. Une fois GitHub
    ou GitLab relié, leurs propres règles prennent le relais.
- **L'historique et les numéros de version affichés** attendent l'intégration de GitHub ou GitLab,
  pour ne pas doubler git. Le compteur de versions du moteur (`runs.version`) ne change pas.

### Le serveur d'exécution

- **Un conteneur Docker isolé par projet.** Il garde le dépôt récupéré et le cache d'installation.
- **Ce qu'il fait :**
  - il récupère et pousse le dépôt, et installe les dépendances ;
  - il lance le drizzle-kit du projet, puisque les migrations dépendent de sa version ;
  - à chaque commit, il lance `tsc`, le lint et `nocode check` : c'est notre CI ;
  - il fait tourner le serveur de langage TypeScript de l'éditeur.
- Un seul travail à la fois par projet. Le conteneur s'arrête quand il ne sert plus.

### L'éditeur

- **Trois vues d'un workflow** : Organigramme (par défaut), Pile, et Code, le fichier TypeScript
  exact. Le choix est retenu pour chaque personne, et la sélection est partagée entre les vues.
- **Les réglages de l'étape** choisie s'ouvrent dans un tiroir à droite.
- **Le déclencheur est en haut** de la pile, **la réponse en bas**.
- **L'explorateur** montre tous les fichiers du projet, en un seul arbre, avec un séparateur réglable.
  - Les fichiers d'éléments portent leur icône et s'ouvrent dans les vues. Un filtre « Éléments
    seulement » masque le reste.
  - En lecture seule : les fichiers générés, les migrations, le fichier de verrouillage. Masqué : ce
    que `.gitignore` ignore.
  - Un dossier se charge quand on l'ouvre, et la recherche se fait dans le conteneur. L'index des
    éléments, lui, couvre tout le dépôt.
- **L'éditeur de code** : CodeMirror 6, branché sur le serveur de langage TypeScript du conteneur
  (complétion, erreurs, définition, renommage). C'est un éditeur, pas un IDE web : ni terminal, ni
  débogueur, ni extensions.
- **Un champ d'entrée** porte une icône qui ouvre ses contraintes et sa documentation. Les objets et
  les types nommés viendront plus tard.
- **La documentation** : la source et l'aperçu côte à côte, toujours. Ses liens peuvent viser les
  workflows et les routes du projet.
- **Aucun avertissement de version pendant l'édition**, ni pour une v2 ni pour un renommage : ils
  viennent au déploiement.
- **La règle avec la console** : une chose se modifie à un seul endroit, l'éditeur, qui montre la
  source. Elle se voit à plusieurs, et la console montre ce qui tourne. Les doublons entre l'éditeur et
  les autres menus sont à revoir avec l'interface.

### Les environnements et le déploiement

- **L'outil ne déploie pas** : le développeur héberge où il veut.
- **L'application déployée dit ce qu'elle est.** L'API d'administration donne son commit et les
  versions de ses workflows.
- **`nocode check --env <environnement>`**, facultatif, compare le code à déployer à ce qui tourne
  avant un déploiement.
- **Au démarrage, le moteur** repère les runs pas finis dont la version n'est plus dans le code et les
  marque « bloqués : version absente », au lieu de les reprendre de travers.
- **Les variables d'environnement** sont déclarées par projet, dans le schéma d'env. Leurs valeurs
  vivent chez l'hébergeur, par environnement. L'outil ne connaît que les noms ; l'API
  d'administration pourra dire lesquelles manquent, jamais leur valeur.

### La CLI

`nocode`, un nom provisoire, se réduit à deux commandes :

- `nocode check` : la validation, la durabilité, les migrations, les versions ;
- `nocode upgrade` : mettre à jour le moteur et les conventions d'un projet existant.

Les scripts `generate` et `blocks` de `packages/generator` deviennent inutiles une fois le
TypeScript lu directement.

## Proposé, à valider : Docker sans clé de la maison

Parler au démon Docker revient à être administrateur de la machine. Seul un service à part y a donc
accès.

- **L'exécuteur** est le seul à parler à Docker. Il passe par un proxy qui ne laisse passer que créer,
  démarrer, arrêter et exécuter, et seulement sur les conteneurs qu'il a étiquetés.
- **Une liste fermée d'actions.** L'API de la plateforme lui parle sur le réseau interne, avec un
  secret partagé, et ne peut demander que : récupérer, commiter et pousser, installer, générer une
  migration, vérifier, démarrer ou arrêter le serveur de langage. Jamais de commande libre, ni
  d'image ou de volume choisis par l'appelant.
- **Les conteneurs** partent de notre image (Node, pnpm, git) et tournent avec un utilisateur non root,
  sans privilège. Ils ont :
  - des limites de processeur, de mémoire et de processus, et un délai par travail ;
  - aucun socket Docker à l'intérieur ;
  - une sortie réseau limitée à l'hébergeur git et au registre npm.
- **Le jeton git** est chiffré dans la base. Il n'est passé qu'au travail qui en a besoin, et n'est
  jamais écrit dans le volume.
- **Plus tard**, l'exécuteur pourra partir sur une autre machine, ou passer à une isolation plus forte
  (gVisor, Firecracker), sans changer son API.

## Conséquences

- **Remplacé dans la conception :**
  - le format de définition en JSON (section 3), y compris `{ "ref" }` et `{ "expr" }`, qui deviennent
    du TypeScript ;
  - la génération locale par la CLI ;
  - les brouillons en JSON ;
  - la notion de module de l'outil, que les PR #40 et #41 ont ajoutée et qui est à reprendre ;
  - les étapes 5 à 10 de la phase 3.
- **Gardé :** le moteur, les runs, l'API d'administration, la console, et le modèle en mémoire avec
  ses règles (la portée des valeurs, la validation, la comparaison des versions), désormais nourri par
  le TypeScript.
- **À construire :** le lecteur du TypeScript vers le modèle, la réimpression, le lint de durabilité,
  le serveur d'exécution, la synchro git, l'explorateur, l'éditeur de code. _Révisé le 25 novembre
  2026 : à la place de la réimpression, un rédacteur de modifications ciblées du texte._
- **À alléger :** le code d'aujourd'hui a été pensé pour être généré, et sera désormais écrit par des
  personnes. La section 3 de la conception liste ce qui change :
  - le champ `module` disparaît ;
  - `emits` et `waits` sont lus dans le code ;
  - l'entrée répétée de chaque étape disparaît ;
  - la base passe par des aides du moteur.
- **Les tests :** avant toute modification visuelle, un aller-retour sur tout le projet d'exemple
  Boutique : lire, réimprimer, retrouver le même fichier. Le gros des tests est fait avant que le
  propriétaire teste lui-même. _Révisé le 25 novembre 2026 : l'aller-retour fait des modifications
  ciblées sur la démo et les exemples du générateur, voir la révision en fin d'ADR._
- **Les nouvelles dépendances**, chacune à valider par le propriétaire : les paquets CodeMirror pour
  l'autocomplétion et le TypeScript, un client LSP, un parseur TypeScript, le proxy Docker.

## Ordre de construction

1. Le serveur d'exécution, la synchro git, l'explorateur et l'éditeur de code : on peut déjà modifier
   le projet depuis l'outil.
2. L'index des éléments, puis l'organigramme et la pile, en lecture.
3. La modification visuelle, avec la réimpression et ses tests d'aller-retour. _Révisé le 25
   novembre 2026 : des modifications ciblées du texte, voir la révision en fin d'ADR._
4. Les fonctions et les appels de workflows, qui changent le moteur.
5. Plus tard : GitHub et GitLab par leur API, l'historique, les valeurs d'env dans l'outil.

Une nouvelle maquette, faite d'après cet ADR, passe avant le développement.

## Points ouverts

- **Le vocabulaire :** « Défaire » pour `rollback`, « Pour défaire » pour `undo` ; « En cas d'échec » et
  « Toujours » pour les parties d'Essayer, « Sinon » seulement pour Si.
- **Le projet d'exemple :** `ship-order` se lance sur `order.created` dans ses fichiers, mais sur
  `order.paid` dans la console.
- **Le téléphone :** quelles modifications y sont permises.
- **Le nom du décorateur des fonctions.**
- **Le statut « bloqué ».** `runs.status` est un `text` sans contrainte, donc il n'y a pas de
  migration, comme pour `paused`. Ajouter ce statut reste à accepter par le propriétaire.
- **Les doublons** entre l'éditeur et les autres menus de la console.

## Révision du 25 novembre 2026 : des modifications ciblées du texte

Depuis l'ADR 0023, un workflow est du code ordinaire : des imports, une classe, des méthodes `@Step`
au corps libre, des méthodes d'aide, des commentaires partout. Le modèle ne connaît que le plan de
`run`. Réimprimer tout le fichier depuis lui obligerait à modéliser tout TypeScript, ou à recopier
tel quel tout ce qu'il ignore, ce qui revient à modifier le texte là où il faut. Le propriétaire a
accepté de le dire ainsi.

- **Une modification visuelle est un petit changement du texte**, là où l'index dit qu'est la partie
  (`editWorkflow` de `@repo/element-index`). Le rédacteur lit le fichier une fois, avec le lecteur,
  et écrit au retrait de la place. Le reste du fichier reste tel qu'il est écrit.
  - Un réglage change une option du décorateur `@Step` (ou le troisième argument de `step()`) : les
    essais, le délai entre deux essais, la valeur avec laquelle le run continue. Ou bien la durée
    d'un `sleep`, le délai d'un `waitFor`, la portée d'un `rollback`. Pour un échec, seul ce qui
    est donné s'écrit : changer le code garde un message écrit en code.
  - Supprimer retire l'instruction avec ses commentaires (au-dessus d'elle, et en fin de ligne), les
    méthodes des étapes que plus rien n'appelle avec ce qui les défait, et les noms importés que
    plus rien ne lit. Un `return` dont la valeur est une partie la garde, en `await`.
  - Ajouter écrit l'instruction après une partie, en tête d'un bloc ou à la fin de `run`. Une
    branche qui manque (`catch`, `finally`, `else`) est créée. La méthode d'une nouvelle étape va
    après la dernière méthode `@Step`, sinon après `run` ; les imports qu'il faut vont à leur place
    parmi les autres.
  - Renommer change la méthode d'une étape, ses appels et le `undo: "…"` des `@Step` qui la nomme.
    Ou bien la clé d'une étape écrite sur place, d'un groupe, d'un `sleep` ou d'un `waitFor` : la
    variable qui reçoit l'événement garde son nom.
- **L'étape qui en défait une autre** a, dans le plan, la place de l'étape qu'elle défait : une
  modification la désigne avec `undo: true`. Ses réglages vont dans son propre `@Step`, et la
  renommer renomme sa méthode et le `undo: "…"` qui la nomme. L'éditeur ne la retire pas et n'ajoute
  rien après elle : la vue Code le fait.
- **Les réglages et la documentation du workflow** (le lot E, maquette V2-workflow-reglages, le 29
  novembre 2026). Un workflow a trois onglets : Étapes (l'organigramme, la pile ou le code),
  Réglages et Documentation. Les deux derniers écrivent dans l'objet que reçoit `@Workflow({ … })`
  ou `defineWorkflow({ … })`, par de petits changements du texte, comme le tiroir.
  - **Réglages** change le nom, « Défaire ce qui a été fait si le run échoue » (`rollbackOnFailure`)
    et l'événement qui lance le workflow, choisi parmi ceux de l'application. L'entrée, qui doit
    être le schéma de l'ancien événement, devient celui du nouveau, comme les types que le fichier
    bâtit dessus, et l'import suit ; le rédacteur refuse dès que le fichier dépend autrement de
    l'ancien (un autre workflow qui le lit, un `run` qui type son entrée à la main…), car le code
    lirait le mauvais événement sans que tsc le dise toujours : la liste est dans le README de
    `@repo/element-index`. L'onglet montre les champs de l'entrée, qui se changent dans le fichier
    de l'événement, et, après un changement, ceux de l'ancien que le nouveau n'a pas.
  - **Les champs de l'entrée** (G3 du grand test, le 7 décembre 2026) : un tableau Champ, Type,
    Tableau, Facultatif, Contraintes, une puce par contrainte, celles sur l'ensemble dessous. Ils
    se lisent dans le zod du schéma, celui de l'événement ou celui du workflow, sans l'exécuter :
    ce que le lecteur ne lit pas garde son code, un type `code` ou une règle nommée par sa
    méthode. Les champs d'un objet le suivent à plat, chacun avec son chemin (`items[]`), pour que
    le contrat de l'index, qui donne le schéma d'un événement, n'ait pas de récursion. Le bouton
    après les puces ouvre le popover « Contraintes · champ » (le 8 décembre 2026) : les bornes,
    l'entier et le multiple d'un nombre, la longueur, le format et le motif d'un texte, le nombre
    d'éléments d'un tableau, les valeurs d'une liste de valeurs, chacune écrite quand son champ est
    quitté, comme un réglage, par le rédacteur de zod de `@repo/element-index`. Il ne change que la
    méthode d'une contrainte qui change ; ce qu'il n'écrit pas reste à la vue Code, et il le dit.
    S'y ajoutent (le 8 décembre 2026) « Après » et « Avant » d'une date, `.min(new Date("…"))` et
    `.max(…)` de zod, incluses, un jour ou un moment avec son fuseau ; et « Sans doublon » sur un
    tableau. Zod n'a pas de méthode pour lui : l'outil écrit une seule forme,
    `.refine((items) => new Set(items).size === items.length, "Expected no duplicates")`, que le
    lecteur reconnaît, et seulement sur des textes, des nombres, des valeurs ou des booléens :
    `new Set` tient deux dates ou deux objets pour différents même quand ils disent la même chose.
    « Après » et « Avant » par rapport à un autre champ, que la maquette évoque, demanderaient un
    `.refine` sur l'objet entier : ils restent à la vue Code.
    Les règles en code s'y changent aussi (le 8 décembre 2026, « Contraintes en code ») : une
    règle qui ne fait que vérifier, `.refine` ou `.superRefine`, montre sa vérification en code et
    le message d'un `.refine`, chacun écrit à sa place, et « Retirer » l'enlève ; « Contrainte en
    code » ajoute un `.refine` au champ, et « Contrainte sur l'ensemble », sous le tableau, au
    schéma. Une règle se reconnaît à sa place et à son code tels qu'ils ont été lus : changée
    depuis, elle est refusée. Une règle qui change la valeur (`.trim()`, `.transform(…)`) se lit en
    code et reste à la vue Code, comme un message donné en code. Chaque champ se change dans sa
    ligne (le 8 décembre 2026) : son nom dans un champ, écrit quand il est quitté ; son type dans
    une liste (texte, nombre, booléen, date, liste de valeurs, qui demande d'abord sa première
    valeur, objet) ; Tableau et Facultatif en cases ; « Retirer ». « Ajouter un champ » écrit un
    texte nommé `field`, dont le nom, choisi dans son champ, se tape par-dessus, comme une nouvelle
    partie prend le nom de sa sorte (P7). Le rédacteur des champs de `@repo/element-index` ne change que ce qui
    change : un autre type laisse les contraintes de l'ancien et garde le tableau, `.optional()` et
    la documentation. Il refuse ce qu'il laisserait faux (un autre type sur des règles en code ou
    sur un défaut, « facultatif » ôté quand un défaut le laisse facultatif), et la ligne dit pourquoi.
    Renommer un champ ne change que sa clé : le code qui le lit, tsc le montre faux. Le « + » à
    côté du type d'un objet lui ajoute un champ (le 8 décembre 2026), nommé comme un nouveau
    champ, qui suit l'objet sous son chemin ; un objet que le lecteur ne lit pas champ par champ
    (un spread, `z.record`) reste à la vue Code. Un objet qui a des champs garde son type : en
    changer perdrait ses champs, que seul le code peut décider de garder ailleurs. Le dernier
    bouton de la ligne ouvre « Documentation · champ » (le 8 décembre 2026) : le texte de son
    `.describe("…")`, que zod donne au JSON Schema du schéma, donc à qui l'envoie. Il s'écrit à
    Entrée ou quand il est quitté, vidé il est retiré ; une documentation donnée en code (une
    constante, `.meta(…)`) reste à la vue Code. L'index la relaie : l'entrée tirée d'un événement
    la montre en lecture seule.
  - **En lecture seule** : le slug, par lequel les runs en cours et le journal connaissent le
    workflow ; la route d'un workflow HTTP, car dans une app générée `route` ne fait que la dire à
    l'API d'admin, et c'est le contrôleur de son module qui la sert. Changée dans les réglages
    seuls, l'ancienne route lancerait encore le workflow, et la nouvelle répondrait 404 : elle se
    change dans la vue Code, avec son contrôleur.
  - **Documentation** : la `description` en Markdown, tapée à côté de son aperçu (au-dessus de lui
    quand le volet est étroit). Elle s'écrit quand la frappe s'arrête (800 ms), quand on quitte le
    champ et quand le volet s'en va ; fermer l'onglet du navigateur pendant la pause demande
    d'abord. Ses liens nomment un élément du projet (`workflow:create-order`, `route:POST:/orders`,
    `event:order.paid`), que le menu « Lien » cherche et que l'aperçu dessine comme l'élément. Le
    type de `defineWorkflow` n'a pas de `description`, que tsc refuserait : un tel workflow se
    documente en classe `@Workflow`.
  - **Restent à la vue Code**, et la console le dit : un réglage écrit en code (une constante, un
    raccourci, ce qu'un `...` peut donner), sauf un nom écrit en code après ses deux-points, qu'une
    valeur tapée remplace ; l'événement quand l'entrée n'est pas son schéma, ou que `run` la type à
    la main ; l'entrée d'un workflow HTTP ; une autre sorte de départ (planifié, une table…).
- **Les valeurs** (le lot D, maquette V3-valeur, le 28 novembre 2026) : la condition d'un Si, ce
  qu'un Émettre envoie, ce qu'une attente attend, la méthode, l'adresse, les en-têtes et le corps
  d'une étape HTTP. Chaque valeur est une référence à un nom que le code a là où elle va, une
  valeur fixe ou une expression, choisie dans le tiroir. Ces noms sont ceux que le code déclare et
  peut lire là : l'entrée, le résultat d'une étape d'avant, l'élément ou le compteur d'une boucle,
  une variable déclarée avant, une fonction du bloc, puis ce que le fichier importe et déclare à
  son niveau ; une étape en méthode a ses paramètres et ce que son corps déclare avant, pas ce que
  `run` déclare. `undefined`, `NaN`, `Infinity` et `globalThis` se lisent en expression, comme une
  chaîne à un échappement que JSON ne lit pas (`"\x41"`, `"\0"` ; `'it\'s'` reste une valeur
  fixe), un BigInt ou un nombre trop grand (`1e400`). Le lecteur classe chaque valeur écrite, et
  donne les noms connus à un endroit ; le rédacteur refuse une référence à un nom que le code n'a
  pas là (un nom qu'un bloc déclare plus loin cache celui du dehors), une expression qui n'en est
  pas une, et un en-tête au nom que `fetch` refuserait, qui n'est pas un token d'HTTP
  (`Content Type`). Une adresse ou une méthode écrite en raccourci (`{ url }`) devient une
  propriété (`url: …`). Restent à la vue Code : un objet qui n'est pas écrit champ par champ (avec
  un `...`, une méthode, une clé calculée, ou en raccourci comme `{ headers }` et `{ match }`), un
  corps donné par une valeur (`body: order`), des options qui ne sont pas un objet
  (`httpRequest(options)`), une méthode écrite en code (`method: verb`) ; et une condition ou une
  valeur qui appelle une étape ou le moteur, car la réécrire ôterait cet appel du workflow : le
  rédacteur la refuse, et le tiroir montre une telle condition entière, en lecture seule.
- **La complétion d'une expression** : dans le mode Expression d'une valeur (la condition d'un Si,
  un champ des données, de la correspondance, des en-têtes ou du corps, l'adresse ; la méthode reste
  un choix), le tiroir propose au fil de la frappe ce que le TypeScript de la branche propose à cet
  endroit. Il passe par le client du serveur de langage que l'éditeur a déjà ouvert : aucune
  connexion de plus, et aucune des trois places d'un projet. La question porte sur une copie du
  fichier à côté de lui (`<nom>.__expr__.ts`, dans le même dossier, pour que ses imports et sa
  portée soient les siens). Cette copie contient le texte que le plan a lu, avec la valeur tapée là
  où le rédacteur l'écrirait. Le fichier lui-même ne reçoit rien de ce qui est tapé et reste à la
  vue Code.
  - TypeScript 7 ne propose ni les littéraux d'une union ni les clés d'un objet dans une chaîne
    ouverte. Une chaîne ouverte avant le curseur, que la valeur ne ferme pas plus loin, est donc
    fermée au curseur dans la copie, avec son crochet après un `[` (`input[""]`). Le curseur dans
    une chaîne que la valeur ferme déjà, la copie est la valeur telle quelle, et une proposition
    remplace le littéral entier. Dire si un guillemet plus loin ferme la chaîne du curseur ou en
    ouvre une autre est une heuristique, décrite dans le code : se tromper dans un sens laisserait
    une proposition effacer le code jusqu'à ce guillemet, aussi la règle penche de l'autre, où
    TypeScript ne propose rien (un littéral plus loin qui commence par une ponctuation,
    `"/refunds"`).
  - La copie s'ouvre à la première question d'un tiroir et se ferme avec lui : une autre partie,
    la vue Code ou un autre fichier la ferment. Elle ne reçoit jamais de `didChange` avant son
    ouverture ni après sa fermeture, ni de `completionItem/resolve` : chacun arrête TypeScript 7.
    Une question que la frappe a dépassée est annulée (`$/cancelRequest`).
  - Le tiroir ne propose pas ce qu'il ne doit pas écrire : ce qui part de `this` ou de `super` (un
    appel d'étape ; rien n'est demandé après `this.`), une variable ou une classe déclarée plus
    loin, un import à ajouter, un modèle à trous. Lire là un nom déclaré plus loin échouerait à
    l'exécution, et le rédacteur ne vérifie que la syntaxe d'une expression, pas les noms qu'elle
    lit : la liste seule l'écarte. Un nom que l'expression lie elle-même avant le mot est proposé :
    le paramètre d'une de ses fonctions (fléchée, `function` ou méthode), ce que déclare un `const`,
    un `let`, un `var`, un `for…of` ou un `catch`, déstructuration comprise, le nom d'une fonction
    ou d'une classe. La portée de chacune de ses fonctions n'est pas lue : le paramètre d'une
    fonction voisine compte aussi, et un nom déclaré plus loin passe quand il le porte (accepté :
    `f((label) => label) && la` propose `label`). Les noms du moteur importés par le fichier
    (`emit`, `sleep`…) restent proposés, comme dans la liste des références.
  - Une proposition prise remplace le mot sans rien écrire. Entrée écrit ensuite, comme pour toute
    valeur. Échap ferme d'abord la liste, puis remet la valeur, puis ferme le tiroir. Tab ne prend
    jamais une proposition.
  - Si TypeScript n'est pas prêt, aucune liste ne s'ouvre, et Ctrl Espace dit pourquoi. L'état du
    serveur et « Reconnecter » restent dans la barre de la vue Code.
- **Les champs d'un résultat** : en mode Référence, la liste propose sous chaque nom ses champs
  (`label.status`, `delivered?.order_id`). Le résultat d'une étape a rarement un type écrit
  (`return httpRequest(…)`) et l'index ne lit pas les types : c'est TypeScript qui les donne, par la
  même copie, comme s'il voyait un point tapé après le nom à la place de la valeur. Les questions
  partent au focus du champ, une par nom, l'une après l'autre ; elles sont abandonnées quand le
  focus le quitte, et ne reviennent pas pour un nom déjà su tant que le code n'est pas relu. Seuls
  les champs et propriétés sont gardés, pas les méthodes, et seulement ceux qu'une référence sait
  nommer. Les noms du fichier (un import, une table, un événement) ne sont pas demandés : leurs
  membres ne sont pas des données du run. Les champs de l'entrée que l'index connaît restent
  proposés sans TypeScript. Un champ d'un champ (`label.body.id`) se tape.
- **Les entrées d'une étape** : le tiroir d'une étape écrite en méthode montre, sous « Entrées », ce
  que son appel lui donne (`this.label(input.order_id, missing)`), argument par argument, chacun
  sous le paramètre qu'il remplit, avec son type, et chacun une valeur écrite à sa place dans
  l'appel. Ses noms sont ceux de l'endroit de l'appel, pas ceux de la méthode. Un paramètre que
  l'appel laisse se donne après le dernier argument ; un paramètre plus loin attend ceux d'avant.
  Une fonction injectée (`this.invoices.send(…)`) a ses paramètres dans son fichier, que le
  lecteur d'un fichier ne voit pas : l'index les lit, et le tiroir nomme ses entrées comme celles
  d'une méthode de la classe, celles que l'appel laisse comprises. L'écrivain, qui ne lit que le
  fichier du workflow, les prend par leur place : celles que l'appel donne, et la suivante. Une
  fonction que l'index ne connaît pas a ses entrées par leur place, et seules celles que l'appel
  donne se changent. Des arguments étalés, ou une méthode qui prend un paramètre du reste, restent
  à la vue Code ; l'étape qui en défait une autre n'a pas d'entrées, le moteur l'appelle avec ce
  qu'il lui donne. Il n'y a pas d'appel de workflow : un workflow démarre par un événement
  (ADR 0023).
- **Les étapes en base** (décidé le 6 décembre 2026 : du Drizzle reconnu, pas des aides du
  moteur) : une étape dont le corps est une seule requête Drizzle sur le champ de sa classe typé
  `Db`, telle que le générateur l'écrit, se lit comme « Lire une ligne »
  (`select().from(t).where(…).limit(1)`, sa ligne prise par `const [x] =`), « Insérer une ligne »
  (`insert(t).values({ … })`) ou « Mettre à jour » (`update(t).set({ … }).where(…)`). Des
  `emit(…)` et un `return` simple peuvent la suivre. Son tiroir montre sa table, nommée comme
  l'index la connaît ; sous « Où », ses conditions, chacune une colonne de sa table, une
  comparaison (=, ≠, >, ≥, <, ≤ : `eq` à `lte` ; « contient », « est dans », « est vide », « n'est
  pas vide ») et une valeur, liées par « et » (`and`) ou par
  « ou » (`or`) ; sous « Valeurs », les colonnes qu'elle écrit ; et ce qu'elle fait quand aucune
  ligne ne revient :
  continuer, ou échouer avec un code et un message (`if (!x)` ou `if (rows.length === 0)`, puis
  `throw new WorkflowError(…)`). Pour échouer, une mise à jour nomme ses lignes
  (`const rows = … .returning()`). Le rédacteur importe de `drizzle-orm` les opérateurs qu'il
  écrit, et retire ceux que plus rien ne lit. Une mise à jour garde au moins une condition, sans
  quoi elle changerait toute sa table, et une colonne ; une insertion sans colonne prend les
  valeurs par défaut (`values({})`). La vérification qu'une insertion a rendu sa ligne n'est pas
  montrée : elle la rend toujours. Le reste (`like`, une colonne d'une autre table, une
  instruction de plus) se lit comme une étape de code ; des conditions ou des valeurs écrites
  autrement qu'une par une restent à la vue Code. La maquette séparait « Où » de « Seulement
  si » : une requête Drizzle ne les distingue pas, et toutes ses conditions sont sous « Où », que
  Postgres vérifie dans la requête.
- **Les groupes de conditions** (lot 2 des étapes en base) : la maquette met un lien « et » ou
  « ou » entre deux conditions, mais un mélange des deux n'y dit pas lequel passe d'abord. Drizzle
  lie des conditions dans un `and(…)` ou un `or(…)` : toutes celles d'un même niveau se lient donc
  de la même façon, et changer un lien change ceux de son niveau. Pour mêler les deux, « Ajouter un
  groupe » met des conditions entre parenthèses, un `and(…)` ou un `or(…)` parmi les autres. Un
  groupe commence par sa première condition et lie les suivantes autrement que le niveau autour
  de lui (`or` parmi des `and`), ce qu'on veut en ajoutant un groupe ; une condition seule dans un
  groupe garde le sien (`or(c)`), pour que la suivante s'y lie encore. Un groupe ne se met que
  parmi d'autres conditions, et part avec sa dernière. Il n'y a qu'un niveau de groupes : des
  conditions avec un groupe dans un groupe restent à la vue Code.
- **Les comparaisons en mots** (lot 3 des étapes en base) : « contient » est `ilike`, sans tenir
  compte des majuscules, avec le motif `%…%`. Un texte y est écrit avec ses `%`, `_` et `\`
  échappés, pour qu'il se cherche tel quel ; un nom ou une expression va entre les `%` d'un
  gabarit (`` `%${input.name}%` ``), sans être échappé : un `%` ou un `_` qu'il tient garde son
  sens de joker, ce qu'on ne corrigerait qu'en écrivant un échappement illisible dans le code. Un
  autre motif (qui commence par, un joker dedans) et `like` restent du code. « Est dans » est
  `inArray` d'une liste (`["paid", "shipped"]`) ou d'un nom qui en tient une ; une valeur fixe
  n'en est pas une, et le rédacteur la refuse. Passer à « est dans » met la valeur dans une liste,
  et en repartir sort la valeur d'une liste d'un seul élément. « Est vide » est `isNull`, et « n'est
  pas vide » `isNotNull`, que le générateur écrit pour `ne: null` ; ils n'ont pas de valeur. Une
  condition sans valeur qui prend une autre comparaison attend sa valeur pour s'écrire.
- **Changer la table** (F-tiroirs-donnees) : le tiroir d'une étape en base propose les tables du
  projet que l'index connaît, chacune importée d'où elle est déclarée (`@repo/<dossier>` pour
  un paquet, `#src/…` pour une application). La nouvelle remplace l'ancienne partout où la
  requête la lit, ses colonnes dans les conditions comprises, et son import prend la place de
  l'ancien quand plus rien ne lit celui-ci. Les colonnes restent celles de l'étape : une table à
  qui manque une colonne que l'étape lit ou écrit est refusée, avec celle qui manque, plutôt que
  d'en retirer en silence des conditions ou des valeurs.
- **« Formulaire | Code »** (F-tiroirs-donnees) : en tête du tiroir d'une étape en base, Code
  montre, à la place du formulaire de sa requête, le code de sa méthode : ses instructions entre
  ses accolades, sans leur indentation, écrites comme celles d'un bloc de code (les mêmes refus).
  La méthode, son décorateur et ses paramètres restent : ce qui l'appelle les donne, et ses
  réglages ont leurs champs. Du code qui n'est plus une requête que le tiroir lit laisse l'étape
  en code. Une étape écrite en méthode qu'aucun formulaire ne dit (ni requête, ni appel HTTP)
  montre donc son code de même, sans le choix : sans quoi le champ disparaîtrait sous la frappe.
  Le choix reste celui du tiroir ouvert : il revient à Formulaire pour une autre étape.
- **Ajouter une étape en base** (F-tiroirs-donnees) : le menu d'ajout ouvre sur « Données » : Lire
  une ligne, Insérer une ligne et Mettre à jour, d'une table du projet choisie dans l'aperçu. Le
  rédacteur les écrit comme le générateur, pour que le tiroir les lise aussitôt : une lecture
  prend la première ligne (`select().from(t).limit(1)`, puis `return row ?? null`) et son
  résultat est gardé sous le nom de l'étape ; une insertion prend les valeurs par défaut
  (`values({})`) ; une mise à jour s'écrit sans colonne ni condition (`set({})`). Drizzle refuse
  un `set` vide : elle ne change aucune ligne avant qu'on lui donne une colonne, et son tiroir dit
  qu'il lui faut une condition, sans laquelle elle changerait toute sa table. Une classe sans
  base la reçoit dans son constructeur (`@Inject(WORKFLOW_DB) private readonly db: Db`), qu'il
  soit à elle ou ajouté ; un champ `db` d'un autre type la laisse à la vue Code. Les imports
  d'un même module s'ajoutent en une ligne, et les nouvelles lignes dans l'ordre de leurs
  modules.
- **Les champs gardés** (F-tiroirs-donnees) : le tiroir d'une lecture coche les colonnes de sa
  table qu'elle garde, toutes par défaut (`select()`), et montre dessous la forme d'une ligne
  avec le type de chaque colonne. En décocher écrit les autres, chacune sous son nom
  (`select({ id: ordersTable.id })`), dans l'ordre de la table ; « Tout » revient à `select()`.
  Une lecture garde un champ au moins : « Aucun » décoche tout sans rien écrire, jusqu'à ce qu'on
  en coche un. Des colonnes écrites autrement (sous un autre nom, calculées, étalées) restent à la
  vue Code. Une écriture qui rend ses lignes (`returning()`) a de même ses « Champs rendus » :
  toutes par défaut, chacune sous son nom (`returning({ id: ordersTable.id })`) une fois
  décochées ; une écriture qui ne rend rien n'en a pas.
- **Lancer un workflow depuis le menu d'ajout** (V3-ajouter-etape) : « Appels » propose « Lancer
  un workflow », et « Workflows du projet » chaque workflow de l'application qui démarre sur un de
  ses événements, en un clic. « Lancer sans attendre » revient à émettre un événement : l'élément
  écrit l'émission de celui sur lequel le workflow démarre, et son tiroir est celui d'une émission,
  dont le contenu est l'entrée du workflow. Les autres workflows qui démarrent sur cet événement
  partent aussi, ce que l'aperçu dit. « Lancer et attendre » attend son ajout au moteur. Les
  cycles sont refusés : un workflow n'est pas proposé quand son événement ferait démarrer celui du
  fichier ouvert, directement ou par ce qu'émettent ceux qu'il démarre, à toute profondeur (ce que
  le code émet, comme l'index le lit). Un workflow qui démarre sur un événement d'un paquet, ou
  écrit dans un paquet, attend que le menu propose ces événements.
- **Les étapes des fonctions dans l'index** (V3-ajouter-etape) : l'index lit les méthodes `@Step`
  d'une fonction, dans l'ordre de sa classe, avec leurs paramètres tels qu'écrits et leur type, et
  l'API les relaie. Il dit aussi, pour un workflow et une fonction, les modules dont les providers
  les listent, par le chemin de leur fichier : un workflow injecte sans erreur de Nest ce qu'un de
  ses modules fournit aussi. Les `imports` et les `exports` des modules ne sont pas lus.
- **Appeler une fonction depuis le menu d'ajout** (V3-ajouter-etape) : « Appels » propose
  « Appeler une fonction », et « Fonctions du projet » chaque étape (`invoices.send`) des
  fonctions de l'application qu'un module du workflow fournit aussi, en un clic. Une fonction
  qu'un autre module seul fournit n'est pas proposée : il faudrait que l'index lise les `exports`
  et les `imports` des modules, sans quoi Nest pourrait refuser l'injection au démarrage. L'appel
  s'écrit sans entrée, `await this.invoices.send();`, et son tiroir s'ouvre sur ses entrées, que
  l'index nomme : un appel qui ne donne pas encore une entrée obligatoire est une erreur de
  TypeScript jusque-là, comme une émission sans son contenu. La classe appelle la fonction par le
  champ où elle la tient déjà ; sinon, son constructeur la reçoit sous le slug de la fonction en
  camelCase (`carrier-labels` dans `carrierLabels`), numéroté si la classe a déjà ce nom, et
  le fichier l'importe comme une valeur, que Nest lit à l'exécution.
- **Les expressions dans les schémas** (P10 A des retours du grand test, le 7 décembre 2026) : la
  pile et l'organigramme lisent une expression comme son code, sauf ses opérateurs, qui passent en
  signes ou en mots. `===` et `==` sont « = », `!==` et `!=` « ≠ », `>`, `>=`, `<`, `<=` « > »,
  « ≥ », « < », « ≤ » (les signes des conditions d'une étape en base) ; `&&` est « et », `||`
  « ou », `!x` « pas x » ; `x === null` (ou `undefined`, une chaîne vide, `x.length === 0`) est
  « x est vide », et son contraire « x n'est pas vide » ; `x === true` est « x est vrai »,
  `x === false` « x est faux » ; `liste.includes(x)` est « liste contient x », et sa négation
  « liste ne contient pas x ». Un `null` écrit à gauche se lit à droite (`null === x` est « x est
  vide »), un `&&` et un `||` mêlés prennent des parenthèses, et une valeur seule se lit telle
  quelle (« Si `payment.declined` »). Les noms et les valeurs restent du code, chacun une pastille
  aux couleurs de l'éditeur ; un calcul ou un appel (`TRIES - 1`, `isLate(order)`) reste une seule
  pastille, et une étape appelée dans la condition se lit par sa clé. Ce que la liste ne nomme pas
  (`typeof`, `instanceof`, `??`, une condition ternaire) reste une pastille entière. Sont lus
  ainsi la condition d'un Si, ce que parcourt un Pour chaque, ce que rend un Rendre ou un Sortir du
  groupe, et la valeur avec laquelle une étape continue quand elle échoue. Le tiroir montre le code
  tel qu'il est écrit, pour le changer.
- **La valeur des constantes** (P12 A, le 7 décembre 2026) : la pastille du nom d'une constante
  simple porte sa valeur en gris (« `RISK_REVIEW = 70` »). Une constante simple est un `const` en
  haut d'un fichier, un seul nom, de valeur un nombre (signé ou non), un texte ou un booléen, `as
  const` ou non ; une liste, un objet, un calcul ou un gabarit qui insère une valeur n'en est pas
  une, et son nom reste seul. Elle est déclarée dans le fichier du workflow, ou importée d'un fichier
  du projet (`#src/…`, `./…`, `@repo/<paquet>/…`), lu sur la branche tel que commité ; un nom
  déclaré dans le fichier l'emporte sur un nom importé. L'infobulle dit son commentaire (celui
  juste au-dessus de la déclaration) et sa ligne ; un clic sur la pastille va à la déclaration.
  Changer la valeur depuis le tiroir viendra plus tard.
- **Le code d'un bloc de code** (lot 8 du grand test, le 7 décembre 2026) : le tiroir d'un bloc
  « Code » montre son code aux couleurs de l'éditeur, sans le retrait de son bloc, dans un champ
  qui grandit jusqu'à huit lignes. Ce qui y est tapé s'écrit à sa place : ses lignes prennent le
  retrait du bloc, sans les lignes vides qui l'entourent ni le retrait qu'elles partagent toutes ;
  une ligne qui commence dans un gabarit garde ses espaces, qui sont du texte. Le rédacteur refuse
  un bloc vidé (on le supprime), du code qui ne se lit pas, et du code qui sortirait de son bloc :
  lu comme le corps d'une fonction, il doit le rester jusqu'au bout (`}` puis `function more() {`
  se lit, mais fermerait `run`). Entrée commence une ligne, Ctrl Entrée écrit, comme quitter le
  champ. Le champ ne propose pas encore de complétion : la vue Code la donne.
- **Les champs spécialisés** (P15 du grand test, le 7 décembre 2026) : une durée (Dormir, délai
  d'une attente, délai entre les essais) est un nombre et son unité côte à côte, les unités dites
  en français (ms, s, min, h, j, écrites `ms`, `s`, `m`, `h`, `d`). L'unité choisie s'écrit
  aussitôt ; un nombre à virgule s'écrit avec un point ; une durée tapée entière dans le nombre
  (« 2h ») s'écrit telle quelle, et ce que le moteur ne lirait pas, le rédacteur le refuse. Une
  durée du code que le moteur ne lirait pas se montre telle quelle, dans un champ de texte. Les
  essais ont − et +, qui s'écrivent aussitôt ; − s'arrête à un essai, et aucun des deux ne bouge
  des essais écrits en code. La méthode d'un appel HTTP prend sa couleur, celle des routes.
  Ensuite (le 8 décembre 2026), le reste de P15 dans les valeurs : un champ de ce qu'un Émettre
  envoie ou de ce qu'une attente fait correspondre a, en valeur fixe, le contrôle que le schéma
  de l'événement (lu par l'index) donne à son type. Un booléen a Oui | Non, ni l'un ni l'autre
  tant qu'il n'est pas donné. Une liste de valeurs a la liste de ses valeurs. Un texte
  `z.iso.date()` a un champ de date. Un texte `z.iso.datetime()` a un champ de date et d'heure
  (« Date UTC ») : le moment tapé s'écrit en UTC avec ses secondes, comme `z.iso.datetime()` le
  prend par défaut. Un champ ajouté sous ce nom s'ouvre sur ce contrôle. Ce que le contrôle ne
  montrerait pas (une valeur hors de la liste, un jour écrit autrement, un décalage) reste un
  texte, et un tableau de ce type garde les types de toujours. Puis, le même jour, un
  `z.date()` et les valeurs d'une étape de base de données. Un `z.date()` est un `Date` : son
  champ de date et d'heure écrit l'expression `new Date("…Z")` et la relit, une autre restant une
  expression. L'index lit, pour chaque colonne d'une table, ce que Drizzle en donne : les valeurs
  qu'elle liste (`text({ enum })`, un `pgEnum`), son mode et une liste (`.array()`). La valeur
  d'une colonne, dans une insertion, une mise à jour ou une condition = ≠ > ≥ < ≤, a donc le
  contrôle de son type : la liste, Oui | Non, un `Date` pour un `timestamp` (un texte en UTC
  dans son mode `"string"`), un jour pour un `date`. Une colonne de nombres, comme un champ de
  nombres, s'ouvre en valeur fixe sur Nombre. Ce que Drizzle donne autrement (un `numeric` en
  texte, un `bigint` en `BigInt`, un `date` en mode `"date"`, une liste) garde les types de
  toujours. Puis les arguments d'un appel : l'index donne déjà le type que chaque paramètre
  écrit, celui d'une méthode de la classe ou d'une fonction injectée. Une entrée a le contrôle de
  `boolean`, de `number`, d'un `Date` et d'une union de textes (`"low" | "high"`), une liste.
  Le reste (`string`, un nom de type, une union avec `null`) garde les types de toujours :
  l'index ne résout pas les types, et le tiroir ne devine pas.
  L'horloge en mots n'a pas de place : le moteur n'a pas de déclencheur cron, que la conception
  repousse.
- **Les actions d'une étape** (P11 C du grand test, le 7 décembre 2026) : une étape écrite en
  méthode qui fait plus d'une chose montre, sous sa ligne de la pile, une sous-ligne par action
  dans l'ordre de son code : chaque requête de la partie connue de Drizzle (Lire, Insérer, Mettre
  à jour), sa garde à part (« Si absent »), un appel HTTP, une émission, ce qu'elle rend ; les
  instructions qui se suivent et que l'outil ne connaît pas font une action « Code », dont les
  lignes s'affichent en couleur au survol. L'étape garde sa clé et son type ; celle dont un appel
  HTTP n'est qu'une part est une « Étape de code » (ou une Transaction), qui dit combien d'actions
  elle fait. Au-delà de trois, elle est repliée d'office, une ligne de résumé à la place. Un clic
  sur une sous-ligne ouvre le tiroir de l'étape sur cette action, dans sa section « Ses actions »,
  qui mène aux lignes de chacune. Les actions n'ont pas de statut dans un run : le moteur rejoue
  l'étape entière. Dans l'organigramme, ce sont des sous-boîtes dans la carte de l'étape, sous son
  titre ; repliées, une ligne pointillée les résume, et le chevron à droite du titre les déplie.
- **Le formulaire d'un événement** (lot 8 du grand test, maquette V3-evenement-table, le 7 décembre 2026) : un fichier d'événement s'ouvre sur son formulaire, et son code est à
  une bascule ; le choix est retenu pour chaque personne, comme la vue d'un workflow. Le formulaire
  montre la description, la charge utile dans le tableau de G3, relue dans le navigateur depuis le
  fichier ouvert, et les workflows de la branche qui l'émettent, qu'il lance ou qui l'attendent,
  d'après l'index : par application (le dossier `apps/<slug>` prend le nom de l'application de ce
  slug), puis par paquet. Ouvert à une ligne (une recherche, un problème), l'événement montre son
  code, car le formulaire n'a pas de lignes. Les champs de sa charge utile s'ajoutent, se
  renomment, prennent un autre type et se retirent dans leur tableau, et leurs contraintes se
  changent dans leur popover (G3) ; son nom, dans la vue Code.
- **Créer un workflow** (lot 8 du grand test, maquette V3-nouvel-element, le 7 décembre 2026) :
  « Nouveau workflow », dans l'explorateur, écrit le fichier `<slug>.workflow.ts` dans le dossier
  choisi (le dernier dossier ou fichier choisi dans l'arbre, sinon celui du fichier ouvert), sa
  classe dans les providers du module le plus proche en remontant jusqu'à `apps/<application>/src`
  (dans un dossier, le module qui porte son nom, sinon le premier ; jamais celui du moteur,
  `src/workflows/workflows.module.ts`, dont le contrôleur ferait un import circulaire : depuis son
  dossier, c'est `app.module.ts`, dont les providers objets restent), et, pour une requête, sa route
  dans le contrôleur de ce module : celui qui porte le nom du module, sinon le premier listé, et
  s'il n'y en a aucun, un contrôleur créé et ajouté aux `controllers`. Le workflow naît sans
  entrée ni partie ; un paramètre de chemin s'ajoute ensuite dans la vue Code. Sur un événement,
  il prend la charge de l'événement en entrée, et seuls ceux de son application sont proposés. Les
  fichiers partent en brouillons ensemble, tous ou aucun (`PUT …/repository/drafts/batch`, trois
  au plus) : un fichier créé que la branche a déjà, ou qu'un brouillon a déjà, refuse le tout
  (`file_exists`), plutôt que d'écrire par-dessus. Le module et le contrôleur sont relus après ce
  que leur volet enregistrait. L'explorateur montre dans leur dossier les fichiers qu'un brouillon
  ajoute.
- **Les fichiers secondaires** (lot 6 du grand test, P14 A, le 7 décembre 2026) : la configuration
  à la racine (`turbo.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `.oxfmtrc.json`,
  `oxlint.config.ts`, `lefthook.yml`, `.gitignore`, `.npmrc`), les dossiers `tooling/`, `docker/`
  et `scripts/`, le verrou des paquets, les migrations et les `.d.ts` sont grisés dans
  l'explorateur, et un lecteur d'écran l'entend (« Fichier secondaire »). C'est un goût de
  lecture, pas une règle d'équipe : une préférence de chacun, gardée dans le navigateur
  (Réglages › Éditeur), Normaux, Grisés (par défaut) ou Masqués. Masqués, le fichier ouvert,
  ceux qui ont un brouillon et leurs dossiers restent, grisés : ce sur quoi l'on travaille ne
  quitte pas l'arbre. Le même fichier dans une application (`apps/api/tsconfig.json`) est le
  sien, et n'est pas secondaire.
- **Les dossiers** (lot 6 du grand test, le 7 décembre 2026) : `apps` est ouvert d'emblée, lu avec
  la racine : les applications sont ce que l'on vient voir dans l'éditeur. Un dossier dit ce qu'il
  tient par son icône : à la racine, `apps`, `packages`, `tooling`, `docker`, `scripts` et `docs` ;
  sous `apps`, une application du projet par son type (une API, un site), d'après les
  applications que l'outil connaît, en attendant qu'il les lise dans `apps/*` (lot 3) ; un paquet
  `db`. Les autres restent un dossier, ouvert ou fermé.
- **Le menu de la branche** (lot 6 du grand test, maquette F-branches, le 7 décembre 2026) : le
  bouton de la branche ouvre un menu qui cherche en tapant. Il montre la branche de travail, puis
  les branches du dépôt rangées en dossiers par leur premier « / », puis à la racine les autres et
  celles des environnements, dans leur ordre, avec le nom des environnements qui les font tourner
  et leur protection. « Créer une branche depuis… » demande son nom, la branche d'où elle part (la
  branche par défaut du dépôt d'abord) et si l'éditeur passe dessus
  (`POST …/repository/branches`, qui existait). L'avance d'une branche sur celle d'où elle part
  (« 2 commits d'avance » de la maquette) n'est pas dite : l'outil ne la lit pas encore.
- **La largeur de l'explorateur** (lot 6 du grand test, maquette F-deplacer, le 7 décembre 2026)
  suit son bord droit, comme le bord d'un tiroir suit le sien : glissé, aux flèches, gardée dans
  le navigateur, rendue par un double-clic. Déplacer un fichier est venu ensuite (« Renommer et
  déplacer un fichier », plus bas).
- **Le menu de l'explorateur** (lot 6 du grand test, maquette F-deplacer, le 7 décembre 2026) :
  le clic droit sur une ligne, ou la touche menu, offre « Nouveau workflow… » et « Nouveau
  fichier » dans le dossier de la ligne (celui d'un fichier ; la racine sous les lignes), puis
  « Copier le chemin », et « Supprimer… » sur un fichier. Le nouveau fichier se nomme dans un champ en tête de son dossier ; un nom
  pris, ou que le dépôt refuse, se dit en tapant. Entrée le crée vide, en brouillon qui part de la
  tête lue (`PUT …/drafts/batch`, `baseSha` nul : l'API le refuse si la branche ou un brouillon
  l'a déjà), puis l'ouvre. Les autres entrées de la maquette sont venues ensuite : « Nouvelle
  fonction… » et « Nouvel événement… » avec leurs fenêtres, « Nouveau dossier » et « En faire un
  module… » plus bas. « Supprimer… » demande une fois, puis supprime le fichier par un
  brouillon sans texte, qui part de la tête de la branche et du blob qu'elle tient
  (`PUT …/drafts`) ; un fichier que seul un brouillon ajoute voit ce brouillon abandonné.
  « Garder le fichier », en l'ouvrant, le rend jusqu'au commit. Ouvert, le fichier se ferme
  d'abord, et l'éditeur attend que son panneau soit parti : ce qui y était tapé et attendait
  passe alors avant la suppression dans la file du brouillon, au lieu de réécrire le fichier
  après elle.
- **Renommer et déplacer un fichier** (lot 6 du grand test, maquette F-deplacer, le 7 décembre 2026) : « Renommer » (F2) change le nom dans la ligne même, « Déplacer vers… » demande le
  dossier, et un fichier glissé sur un dossier, ou sous les lignes, y part. Le déplacement est deux
  brouillons que l'API fait d'un coup, dans une transaction (`POST …/drafts/move`) : le texte du
  fichier, ou celui de son brouillon, au nouveau chemin, et un brouillon qui le supprime de la tête
  à l'ancien ; un fichier que seul un brouillon ajoute n'y laisse rien. Un chemin que la branche ou
  un brouillon a déjà est refusé (409). Le défaire est le même déplacement dans l'autre sens : le
  brouillon qui supprimait le fichier redevient une modification, ou disparaît si le texte est
  celui de la branche ; l'avis sous l'arbre le propose (« Annuler »). Ouvert, le fichier se ferme
  d'abord, comme pour une suppression ; ce qui y attendait passe avant le déplacement dans la file
  de son brouillon, puis il se rouvre à son nouveau chemin. « Changements » montre une suppression
  et un ajout : la lettre R de la maquette demanderait que les brouillons sachent d'où ils
  viennent. Un dossier ne se déplace pas. Un fichier binaire, d'abord refusé (422), se déplace
  depuis les brouillons d'octets (plus bas).
- **Les imports d'un fichier déplacé** (le 8 décembre 2026) sont réécrits avec lui, sans
  TypeScript : `getEditsForFileRename` demanderait au serveur de langage un programme chargé avec
  les brouillons de toute la branche, quand l'éditeur ne lui donne que le fichier ouvert.
  `element-index` lit les imports avec Lezer (`import … from`, `export … from`, `import(…)`), les
  résout par les conventions du projet (relatif, `#src/…`, `@repo/<paquet>/…`) et les écrit
  comme ils l'étaient : un relatif reste relatif, un `#src/…` le reste tant que le fichier reste
  dans la même application, et devient `@repo/<paquet>/…` quand il entre dans un paquet. Le
  fichier déplacé nomme aussi ses propres imports depuis son nouveau dossier. L'éditeur trouve
  ceux qui peuvent l'importer par la recherche de la branche (son nom entre guillemets, en
  expression régulière), lit chacun comme il le montre une fois ses enregistrements arrivés,
  formate ceux en `.ts`, et envoie leurs textes avec le déplacement : l'API enregistre tout ou
  rien, et un fichier revenu au texte de la tête perd son brouillon, si bien qu'« Annuler » défait
  aussi les réécritures. Restent tels quels un `require`, un module nommé par une variable et un
  alias que les conventions ne connaissent pas (les `paths` d'un tsconfig). Une recherche
  incomplète, ou sans réponse, n'empêche pas le déplacement : l'avis dit que des imports peuvent
  encore nommer l'ancien chemin. 200 fichiers réécrits au plus, pour que leurs textes tiennent
  dans le corps d'une requête.
- **Un nouveau dossier** (lot 6 du grand test, maquette F-deplacer, le 7 décembre 2026) se nomme
  dans le champ d'un nouveau fichier. Git ne garde pas un dossier vide : un `.gitkeep` vide le
  tient, en brouillon comme un nouveau fichier, et ne s'ouvre pas. L'arbre montre les dossiers que
  seuls des brouillons font, avec ce qu'ils y ajoutent : la branche ne les a pas, et leur lecture
  répond 404, qui n'est pas une erreur pour eux. Un fichier déplacé, ou créé, dans un dossier
  nouveau y paraît donc aussi.
- **Faire d'un dossier un module** (lot 6 du grand test, maquette V3-explorateur, le 8 décembre 2026) : « En faire un module… », dans le menu d'un dossier sous le `src` d'une application,
  écrit son module NestJS, nommé comme le générateur nomme un module (`orders/shipping` donne
  `shipping.module.ts` et `OrdersShippingModule`), vide (`@Module({})`), et ajoute sa classe à la
  fin des imports du module le plus proche au-dessus, avec l'import de son fichier. Les deux
  fichiers s'enregistrent en brouillons ensemble. Ce qui se crée ensuite dans le dossier va dans
  ce module : le module le plus proche d'un nouvel élément compte ceux que des brouillons
  ajoutent, et laisse ceux qu'ils suppriment, comme l'explorateur les montre. Les providers du
  module au-dessus restent les siens : déplacés, ils quitteraient les classes qui les injectent,
  et Nest ne les trouverait plus. Les imports d'un module tiennent des appels
  (`LoggerModule.forRootAsync(…)`, `WorkflowsModule.forFeature(…)`) : la classe s'ajoute à côté,
  et seuls des imports qui ne sont pas une liste écrite (une constante, un `...`) sont refusés.
  Le dossier qui a déjà son module ne l'offre pas, ou le dit dans la fenêtre quand l'arbre ne
  l'a pas encore lu ; ce que le module au-dessus refuse se dit dès qu'elle s'ouvre, puisqu'il n'y
  a rien à taper.
- **Un fichier CSV** (lot 6 du grand test, maquette V3-fichier-ordinaire, le 7 décembre 2026)
  s'ouvre sur le tableau de ses lignes, la première nommant les colonnes ; « Tableau | Source »
  bascule vers son texte, où il s'écrit, et le choix est retenu comme celui d'un événement. Le
  séparateur est celui que porte la première ligne : « , », « ; » ou une tabulation. Le tableau
  s'arrête à 1 000 lignes.
- **Une image ou un autre fichier binaire** (lot 6 du grand test, maquette V3-fichier-ordinaire,
  le 7 décembre 2026, la route acceptée par le propriétaire le même jour) s'ouvre au milieu de son
  panneau : une image se dessine sur un damier, avec son format, sa taille en pixels et en octets ;
  tout autre fichier dit qu'il ne s'ouvre pas. Tous ont « Télécharger », aussi un fichier texte de
  plus de 2 Mo. Leurs octets viennent d'une route à eux (`GET …/repository/raw`, jusqu'à 20 Mo),
  que l'exécuteur rend en base64, son client étant en JSON. Le blob est l'ETag, et le blob lu est
  dans l'adresse de l'image (`sha`, que la route ne lit pas) : une page garde une image par
  adresse, quoi que disent ses en-têtes, et une nouvelle version se dessinerait sinon comme
  l'ancienne. Les octets d'un dépôt ne s'exécutent pas dans la console : seules les images d'une
  liste fermée se montrent, un SVG (qui peut porter un script) s'enregistre, rien n'est deviné
  (`nosniff`), et une page ouverte à l'adresse est en bac à sable (CSP `sandbox`).
- **Des brouillons d'octets** (lot 6 du grand test, le 7 décembre 2026, le changement de table
  accepté par le propriétaire le même jour) : « Remplacer » met à la place d'une image une autre de
  son type (le fichier garde son nom), de 2 Mo au plus comme un texte. Un brouillon tient ses
  octets en base64 dans son texte, une colonne `encoding` (`utf-8` par défaut, `base64`) le disant,
  plutôt qu'une colonne `bytea` à côté : le contenu reste un, nul pour une suppression, et les
  routes des brouillons ne changent que d'un champ. Le commit les écrit tels quels (l'exécuteur
  reçoit `encoding` avec le changement). Des octets ne se fusionnent pas ligne à ligne : comme une
  suppression, le brouillon garde les siens, et prend la tête pour base (« Garder la vôtre »), ou
  s'abandonne (« Prendre celle de la branche »). La recherche ne les lit pas. Un fichier binaire se
  déplace ainsi, avec ses octets, jusqu'à 2 Mo (413 au-delà). La console les dessine depuis le
  brouillon, sans route de plus : son adresse est faite des octets lus (une URL `data:`, qui n'a
  rien à libérer, comme en aurait une `blob:`).
- **Un fichier Markdown** (lot 6 du grand test, maquette V3-fichier-ordinaire, le 7 décembre 2026)
  s'ouvre avec son aperçu à côté de sa source, comme la documentation d'un workflow, et dessous
  dans un panneau étroit ; « Source | Côte à côte | Aperçu » en montre un seul, et le choix est
  retenu. L'aperçu est le Markdown de la documentation, qui lit désormais les tableaux comme GitHub
  les écrit : les README que le générateur écrit en ont. Il reste un Markdown de quelques choses :
  une citation ou un titre au-delà de ### restent du texte, une image le lien de son adresse.
- **La couleur des fichiers qui ne sont pas du code** (lot 6 du grand test, le 7 décembre 2026,
  les paquets acceptés par le propriétaire le même jour) : un fichier YAML (`@codemirror/lang-yaml`),
  Markdown (`@codemirror/lang-markdown`, la variante de GitHub, avec ses tableaux), un Dockerfile
  (le mode de `@codemirror/legacy-modes`) et un fichier de variables d'environnement s'écrivent en
  couleur, avec les jetons du code : une clé comme celle du JSON, une chaîne, un commentaire ; le
  Markdown ajoute ses titres en gras, l'emphase, ses liens soulignés. Un Dockerfile et un fichier
  de variables se reconnaissent à leur nom (`Dockerfile.dev`, `.env.example`). Le fichier de
  variables a une petite langue à nous : le mode des « properties » de Java, le plus proche,
  coupe une valeur à chaque « : », celle d'une URL de base de données comprise. Le diff de
  « Changements » et les blocs de code d'un aperçu suivent les mêmes langues.
- **L'accueil de l'éditeur** (P18 du grand test, maquette V3-accueil, le 7 décembre 2026), sans
  fichier ouvert : la branche, si elle est celle par défaut et quels environnements la suivent,
  avec « Changer de branche » ; les changements en attente, chacun ouvrant son fichier, et
  « Ouvrir les changements » ; les six derniers fichiers ouverts dans le projet, gardés par ce
  navigateur comme ses autres préférences ; l'état : le dernier déploiement de Dev, réussi ou non,
  quand et à quelle étape, et les dernières vérifications de la branche, que l'explorateur lance ;
  « Créer » ; les raccourcis à connaître ; puis les éléments de la branche et leurs problèmes. La
  maquette disait aussi l'avance de la branche sur
  celle dont elle part et les lignes ajoutées et retirées de chaque changement : l'API ne dit pas
  la première, et la seconde demanderait de relire chaque brouillon et sa base. « Créer » n'a que
  « Nouveau workflow » : les fenêtres d'une fonction, d'un événement et d'une table n'existent pas
  encore.
- **Un brouillon que l'outil n'enregistre pas** (lot 6 du grand test, maquette F-editeur-etats, le
  7 décembre 2026) : quand l'outil ne répond pas (le serveur d'exécution arrêté, une passerelle
  sans rien derrière, pas de réponse du tout), l'en-tête du fichier dit « Non enregistré » et dans
  combien de secondes vient le nouvel essai, avec « Réessayer » (et Ctrl S) pour essayer tout de
  suite. La file du brouillon réessaie seule à 2, 5 et 10 s, puis toutes les 30 s, sans limite,
  même le fichier quitté ; un enregistrement suivant la remplace, un abandon la jette, une fusion
  la fait d'abord. Un refus (la branche a bougé, une protection) se dit et ne se réessaie pas : il
  se répéterait. Ce qui est tapé reste dans la page, pas dans le stockage du navigateur : fermer
  l'onglet ou recharger la page demande d'abord.
- **Les groupes de champs en JSON** (lot 8 du grand test, maquette V2-organigramme, le
  7 décembre 2026) : le corps et les en-têtes d'un appel HTTP, ce qu'envoie un Émettre et ce
  qu'attend une attente se modifient en « Champs », un par un, ou en « JSON », en entier, pour ce
  que les champs ne disent pas (un objet imbriqué, une liste, une référence). Chacun s'ouvre sur
  ses champs quand il est écrit champ par champ ou n'en a pas encore, sur son code sinon. Le côté
  JSON écrit une expression, que le rédacteur vérifie à la lecture seulement, comme partout dans
  le tiroir : les noms qu'elle lit, c'est le serveur de langage qui les dit. Vide, le groupe est
  retiré, sauf ce qu'envoie un Émettre, qui devient `{}`. Les colonnes d'une étape en base restent
  champ par champ : elles sont aux tiroirs des données. Le champ est celui du tiroir, sans le
  repli ni les numéros de ligne de la maquette : le tiroir ne charge pas CodeMirror.
- **La fin de `run`** : « Ajouter une partie », au bas de la pile, écrit la partie avant le `return`
  ou l'échec qui termine `run`, et avant le commentaire au-dessus de lui. Rien ne s'ajoute après un
  `return` ou un échec, ni après du code qui finit par l'un d'eux, un `break` ou un `continue` : la
  partie ne s'exécuterait jamais. Le rédacteur le refuse, et le tiroir ne propose pas « Ajouter
  après » sur un Rendre ou un Échouer.
- **Les refus.** Ce que le rédacteur ne saurait pas écrire juste, il le refuse, avec sa raison en
  français, et le code ne change pas :
  - une partie qui n'est plus là où le plan la lisait, un bloc de code, une partie prise dans une
    autre expression ; retirer une partie qui déclare un nom que le code lit plus loin ;
  - un nom qui n'est pas un identifiant, un mot réservé, un nom que la classe ou le fichier a déjà,
    ou qu'une variable visible à cet endroit porte ;
  - une clé avec un point ou qui finit par un numéro (`#2`) : le moteur les ajoute lui-même, et elle
    pourrait être la clé complète d'une autre partie ; à l'ajout comme au renommage, une clé (ou le
    nom d'une étape en méthode) qu'une autre partie du même bloc de clés a déjà, car le moteur
    numéroterait l'une d'elles à nouveau et le journal des runs en cours ne la retrouverait plus.
    Seul un groupe ouvre un bloc de clés, pas un Essayer, un Si ou un Pour chaque. Au renommage
    encore, une clé écrite en code ;
  - du code tapé (une condition, une liste, une valeur) qui n'est pas une seule expression ; une
    durée que le moteur ne prendrait pas ; un code d'échec hors de 100 à 599 ;
  - enfin, des changements qui se chevauchent, ou qui laisseraient au texte plus d'erreurs de
    lecture qu'il n'en avait. Une erreur imprévue du rédacteur devient elle aussi un refus.
- **Le formatage** : après la modification, l'API formate le fichier avec oxfmt, la version que les
  projets générés ont, et le `.oxfmtrc.json` de la branche (`POST …/repository/format`, un fichier
  `.ts` seulement). De ces réglages, elle ne garde que ceux qui disent comment écrire, avec les
  anciens noms de deux d'entre eux qu'oxfmt prend encore (`experimentalSortImports`,
  `experimentalSortPackageJson`), et jamais un fichier qu'ils nomment (`sortTailwindcss.config`).
  Un réglage qu'une version d'oxfmt ajoute, ni gardé ni écarté, fait échouer le typecheck du
  générateur (`formatOptionsOf`). Le code d'un gabarit (du CSS, du Markdown) se formate comme le
  disent ces réglages (`embeddedLanguageFormatting`), comme le fait `pnpm format` dans le projet.
  Sans réglages, ou avec des réglages qui ne se lisent pas ou qu'oxfmt refuse, elle prend ceux
  d'oxfmt.
- **Le formateur, à part** : sur du code assez imbriqué, oxfmt dépasse sa pile native, ce qui
  arrête le processus qui le lance sans erreur à rattraper. L'API le lance donc dans un processus à
  elle (`Formatter`, `format-worker.ts`), sans son environnement ni ses options de Node : démarré au
  premier fichier, et de nouveau après un arrêt, il formate un fichier à la fois. S'il s'arrête
  pendant un fichier, c'est celui-là qui est refusé : « Ce code est trop imbriqué pour être
  formaté. » (400 `invalid`). S'il ne démarre pas, ou ne répond pas en 10 secondes, démarrage
  compris, le fichier reçoit 503 `executor_unavailable`, et le formateur est arrêté : le fichier
  suivant en démarre un autre. Une garde qui mesurait d'abord la profondeur de l'arbre de Lezer
  laissait passer du code que Lezer lit moins imbriqué qu'oxfmt (`async<T,>()=>` répété) : elle
  est retirée.
- **Ce que dit le formateur.** Un fichier qu'il ne formate pas (400 `invalid`, par exemple pour une
  erreur d'avant la modification, ou du code trop imbriqué) reçoit la modification telle que le
  rédacteur l'écrit, et la console le dit sans bloquer : « Écrit sans mise en forme. », suivi de la
  raison. Sans formateur (l'API ou son formateur ne répond pas), la modification s'écrit de même,
  sans rien dire : elle est déjà au bon retrait.
- **L'éditeur la prend comme une frappe** : un seul changement dans l'éditeur de code, que Ctrl Z
  défait ; le brouillon s'enregistre ; les trois vues relisent le fichier. Un texte posé du dehors
  (le brouillon fusionné, abandonné, le fichier relu) fait repartir l'historique de lui : Ctrl Z ne
  défait pas une fusion, et ne remet pas un texte que le brouillon ne tient plus. Pendant qu'une
  fusion du brouillon est en route, rien ne s'écrit dans le fichier, dans aucun de ses volets, même
  rouvert pendant elle (la vue Code et la documentation en lecture seule ; les réglages et le tiroir
  désactivés, ce qu'ils tiennent gardé) : une sauvegarde partie après elle, faite sur le texte
  d'avant, la déferait. Le champ où l'on tape quand elle part est quitté d'abord, et ce qu'il tient
  est fusionné ; seule la documentation qui attend, le menu « Lien » ouvert, attend la fin de la
  fusion : le fichier quitté entre-temps la perd, et la console le dit. Les modifications s'écrivent
  une à une. Une modification lue avant qu'une autre n'arrive est reportée sur le nouveau texte,
  même quand le formateur a changé le fichier au-dessus et au-dessous de sa partie : elle est
  retrouvée à sa place dans le plan du texte formaté. Une frappe entre-temps la fait refuser, à
  refaire. Une modification qui arrive quand son fichier n'est plus ouvert s'enregistre dans son
  brouillon, et la console le dit ; si elle ne peut pas s'écrire, la console le dit aussi.
- **Les tests d'aller-retour** deviennent, sur chaque workflow de la démo et des exemples du
  générateur : les essais de chaque étape changent, chaque partie qui a un nom est renommée,
  chaque partie qui n'est pas du code est supprimée, un Dormir s'ajoute après chaque partie, en
  tête de chacun de ses blocs, en tête et à la fin de `run`, et une étape, une étape HTTP et une
  attente s'ajoutent après une étape en méthode. Quand le rédacteur refuse, c'est pour une raison
  attendue. Sinon, relu après le formateur, le plan a ce changement et rien d'autre. Le texte du
  rédacteur a autant d'erreurs de lecture qu'avant, et une suppression ne laisse aucun nom lu sans
  son import ou sa déclaration (`element-index/src/edit-round-trip.test.ts`). Les autres réglages,
  les autres sortes de parties et les refus sont essayés un à un (`edit.test.ts`).
- **Un Si, un Essayer ou un Pour chaque vide** reste ce qu'il est dans le plan, pour qu'une partie
  ajoutée depuis l'éditeur se voie et se remplisse.
