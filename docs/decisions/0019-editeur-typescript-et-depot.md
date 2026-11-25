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
  restent le modèle en mémoire de l'éditeur ; ils ne sont plus écrits sur disque.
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
  le serveur d'exécution, la synchro git, l'explorateur, l'éditeur de code.
- **À alléger :** le code d'aujourd'hui a été pensé pour être généré, et sera désormais écrit par des
  personnes. La section 3 de la conception liste ce qui change :
  - le champ `module` disparaît ;
  - `emits` et `waits` sont lus dans le code ;
  - l'entrée répétée de chaque étape disparaît ;
  - la base passe par des aides du moteur.
- **Les tests :** avant toute modification visuelle, un aller-retour sur tout le projet d'exemple
  Boutique : lire, réimprimer, retrouver le même fichier. Le gros des tests est fait avant que le
  propriétaire teste lui-même.
- **Les nouvelles dépendances**, chacune à valider par le propriétaire : les paquets CodeMirror pour
  l'autocomplétion et le TypeScript, un client LSP, un parseur TypeScript, le proxy Docker.

## Ordre de construction

1. Le serveur d'exécution, la synchro git, l'explorateur et l'éditeur de code : on peut déjà modifier
   le projet depuis l'outil.
2. L'index des éléments, puis l'organigramme et la pile, en lecture.
3. La modification visuelle, avec la réimpression et ses tests d'aller-retour.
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
  (`editWorkflow` de `@repo/element-index`). Le reste du fichier reste tel qu'il est écrit.
  - Un réglage change une option du décorateur `@Step` (ou le troisième argument de `step()`), la
    durée d'un `sleep`, le délai d'un `waitFor`, le code et le message d'un échec, la portée d'un
    `rollback`.
  - Supprimer retire l'instruction, les commentaires juste au-dessus, les méthodes des étapes que
    plus rien n'appelle avec ce qui les défait, et les imports que plus rien ne lit. Un nom que le
    code lit plus loin, ou une partie prise dans une autre expression, est refusé.
  - Ajouter écrit l'instruction au retrait de sa place, la méthode d'une nouvelle étape après les
    autres, et les imports qu'il lui faut.
  - Renommer change la méthode d'une étape et ses appels, ou la clé d'une étape écrite sur place,
    d'un groupe, d'un `sleep` ou d'un `waitFor`.
- **Le formatage** : après la modification, l'API formate le fichier avec oxfmt, la version que les
  projets générés ont, et le `.oxfmtrc.json` de la branche (`POST …/repository/format`). Sans
  formateur, la modification reste telle que le rédacteur l'écrit, déjà au bon retrait.
- **L'éditeur la prend comme une frappe** : un seul changement dans l'éditeur de code, que Ctrl Z
  défait ; le brouillon s'enregistre ; les trois vues relisent le fichier.
- **Les tests d'aller-retour** deviennent : sur chaque workflow de la démo et des exemples du
  générateur, chaque partie reçoit un réglage, est renommée, supprimée, et suivie d'un ajout ; relu,
  le plan a ce changement et rien d'autre, et le fichier se lit comme avant
  (`element-index/src/edit-round-trip.test.ts`).
- **Un Si, un Essayer ou un Pour chaque vide** reste ce qu'il est dans le plan, pour qu'une partie
  ajoutée depuis l'éditeur se voie et se remplisse.
