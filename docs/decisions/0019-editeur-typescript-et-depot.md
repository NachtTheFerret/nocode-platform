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
  GitHub ou GitLab pour l'instant.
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
  Réglages et Documentation. Les deux derniers s'écrivent dans l'objet que reçoit
  `@Workflow({ … })` ou `defineWorkflow({ … })`, et Réglages dit la forme que suit le fichier.
  - **Réglages** : le nom ; « Défaire ce qui a été fait si le run échoue » (`rollbackOnFailure`,
    que le code ne dit que pour non, oui étant le défaut du moteur, sauf quand un `...` écrit avant
    lui dirait alors non : oui s'écrit `true`) ; l'événement qui le lance, choisi parmi ceux de
    l'application. L'entrée, qui doit être le schéma de l'ancien événement (`input: old.schema` ;
    nommé par une chaîne, l'ancien est celui dont l'entrée est le schéma, le lecteur ne connaissant
    pas le nom des événements des autres fichiers), devient celui du nouveau, comme les types que
    le fichier bâtit dessus (`type Input = z.output<typeof old.schema>`), et l'import suit ; le
    code du fichier bâti à son tour sur ces types (des types, des interfaces, des fonctions, des
    constantes) change de type avec eux. Le `run` d'une classe doit typer son entrée sur ce schéma
    (sur `Input`, ou `typeof old.schema`) : `@Workflow` prend n'importe quel schéma, et tsc ne dirait
    rien d'un type écrit à la main que le nouvel événement ne remplit plus. La console nomme ensuite les champs de l'ancien que le nouveau n'a pas, tant que le
    code a ce nouvel événement : le code qui les lit ne se compilera plus, et il se corrige dans la
    vue Code. Cette entrée se lit dans l'onglet, ses champs dans un tableau, et se
    change dans le fichier de l'événement. Une entrée qui n'est pas le schéma de son événement (un
    schéma à elle, comme celui de legacy-sync dans la démo, ou aucune), ou que `run` type à la
    main, se change dans la vue Code, et l'événement avec elle : le lecteur le dit (`inputOf`), par
    le test même du rédacteur, et l'onglet montre l'événement en lecture seule. L'entrée d'un workflow HTTP se change aussi dans
    la vue Code pour l'instant.
  - **En lecture seule** : le slug, car les runs en cours et le journal connaissent le workflow par
    lui ; la route d'un workflow HTTP, car dans une app générée `route` ne fait que la dire à l'API
    d'admin, et c'est le contrôleur de son module qui la sert. Changée dans les réglages seulement,
    l'ancienne route lancerait encore le workflow, et la nouvelle répondrait 404 : elle se change
    dans la vue Code, avec son contrôleur.
  - **Documentation** : la `description` en Markdown, tapée à côté de son aperçu. Elle s'écrit
    quand la frappe s'arrête (800 ms), quand on quitte le champ et quand le volet s'en va ; fermer
    l'onglet du navigateur pendant la pause demande d'abord. Elle s'écrit en chaîne sur une ligne,
    en gabarit sur plusieurs, et part du code quand elle est vide. Ses liens peuvent nommer un
    workflow, une route ou un événement du projet (`workflow:create-order`, `route:POST:/orders`,
    `event:order.paid`), que le menu « Lien » cherche par ce qu'en dit leur ligne (leur nom, le
    nom d'un workflow, le workflow d'une route), une adresse web restant en vue sous eux, quoi
    qu'on y cherche.
    L'aperçu, et la page d'un workflow dans la console, les dessinent comme l'élément. Le type de
    `defineWorkflow` n'a pas de `description` : l'onglet le dit, sans champ, et un tel workflow se
    documente une fois écrit en classe `@Workflow`, dans la vue Code.
  - **Restent à la vue Code**, et la console le dit : un réglage écrit en code (une constante, un
    raccourci, ce qu'un `...` ou une clé calculée peut donner, un gabarit à `${}`, une chaîne à un
    échappement que le lecteur ne lit pas, comme `\x41`) ; une autre sorte de départ (planifié,
    une table…), ou un départ écrit en code (`trigger: TRIGGER`), que la console dit ensemble.
    Le nom fait exception : écrit en code après ses deux-points (une constante, un
    gabarit à `${}`, un échappement), il laisse un champ vide qui dit ce qu'écrit le code, et une
    valeur tapée le remplace, comme un réglage de partie ; en raccourci, ou qu'un `...` ou une clé
    calculée peut donner (le lecteur les nomme dans `inCodeOnly`), il se dit sans champ, et le
    rédacteur refuse d'écrire par-dessus.
  - **Les refus** de ces réglages, en plus de ceux de toute modification : un nom vide ou sur
    plusieurs lignes ; des réglages qui ne sont pas l'objet écrit tel quel (une constante, un
    appel) ; un réglage écrit en raccourci, ou qu'un `...` ou une clé calculée peut donner ; une
    documentation effacée qu'un `...` ou une clé calculée écrits avant elle donneraient alors ; une
    documentation dans `defineWorkflow` ; pour l'événement, un `trigger.event` qui n'est ni
    `old.name` ni une chaîne, une entrée qui n'est pas le schéma de l'ancien (un schéma à elle,
    comme celui de legacy-sync dans la démo, reste tel qu'il est écrit), l'un ou l'autre qu'un
    `...` ou une clé calculée écrits après lui peuvent donner, une classe dont le `run` type son
    entrée autrement que sur ce schéma (à la main, ou d'un autre fichier : tsc ne le lierait pas à
    l'entrée), un ancien événement qu'un autre workflow du fichier, ou du code hors de ce workflow,
    lit aussi, ou la classe de ce workflow, ou le code du fichier bâti sur son schéma ou sur cette
    classe (il lirait le mauvais, ou un changement qu'il ne connaît pas), un workflow qui lit
    encore l'ancien événement lui-même (`waitFor(old)`) et son schéma ailleurs que dans son entrée
    (`old.schema.parse(…)`, que tsc ne vérifie pas : un type lu dessus suit, tsc le vérifie), et un
    nouvel événement au nom d'un autre que le fichier importe d'ailleurs, ou d'une variable de ce
    workflow là où il lit le schéma de l'ancien (elle prendrait cette lecture). Ils sont essayés un
    à un dans `edit-workflow.test.ts`.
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
  défait ; le brouillon s'enregistre ; les trois vues relisent le fichier. Les modifications
  s'écrivent une à une. Une modification lue avant qu'une autre n'arrive est reportée sur le
  nouveau texte, même quand le formateur a changé le fichier au-dessus et au-dessous de sa partie :
  elle est retrouvée à sa place dans le plan du texte formaté. Une frappe entre-temps la fait
  refuser, à refaire. Une modification qui arrive quand son fichier n'est plus ouvert s'enregistre
  dans son brouillon, et la console le dit ; si elle ne peut pas s'écrire, la console le dit aussi.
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
