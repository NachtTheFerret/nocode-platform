# 0031. Un workflow qui n'exécute qu'un run à la fois

Date : 15 décembre 2026. Statut : accepté le 15 décembre 2026 (« Oui, les six », sur le point K19 du
troisième test de jardinage). Complète l'ADR 0016, qui laissait les limites de concurrence hors
périmètre.

## Contexte

Un workflow de réservation lit d'abord si le matériel est libre, décide, puis écrit la réservation.
Deux demandes envoyées ensemble lisent toutes deux « libre », et toutes deux écrivent (K19). Rien ne
le dit à qui construit le workflow, et aucun essai à la main ne le montre.

Une étape transactionnelle n'y change rien : chaque demande lit avant que l'autre ait écrit. Une
contrainte `unique` suffit quand la règle tient en une colonne, pas quand c'est « ces dates ne
chevauchent aucune autre ».

## Décision

### Un réglage du workflow

```ts
@Workflow({ slug: "book-equipment", oneAtATime: "equipmentId", … })
```

- Le chemin d'un champ de l'entrée : un run à la fois pour chaque valeur de ce champ.
- `true` : un run à la fois pour tout le workflow.
- Absent : les runs vont ensemble, comme avant.

L'éditeur l'écrit depuis les réglages du workflow (« Un seul à la fois »).

### Ce que « à la fois » veut dire

- **Un run garde son tour jusqu'à sa fin**, ses pauses, ses attentes, sa mise en pause par un opérateur
  et son état « bloqué » compris : ce qu'il a lu reste vrai quand il écrit. Les suivants passent dans
  l'ordre de leur création.
- **Une entrée sans ce champ** partage la file des autres entrées sans ce champ : rien ne dit qu'elles
  peuvent aller ensemble.
- **La file est celle d'un workflow**, reconnu par son slug, toutes versions confondues.

### Dans le moteur

- `wf.turns` a une ligne par valeur, au nom du run qui a le tour. Un run dont ce n'est pas le tour est
  rendu `pending`, sans réveil : il n'occupe ni worker ni connexion. Celui qui finit réveille le
  suivant, et le rattrapage le fait si ce réveil s'est perdu.
- Un workflow lancé dans la requête n'a pas de run. Il tient son tour pour un temps qu'il prolonge (15
  secondes), et n'écrit plus rien s'il l'a perdu. Une demande attend son tour 30 secondes, puis est
  refusée : 409, « Une autre demande est déjà en cours : réessayez dans un instant. »
- La révision 18 de l'API d'administration (`runs.turn`) dit qu'un run attend son tour, et derrière quel
  run. La console le montre sur la page du run.

### Un avertissement quand le réglage manque

L'index des éléments avertit quand un workflow HTTP lit une table, décide d'après ce qu'il a lu, puis
écrit la même table, sans `oneAtATime`. C'est un avertissement : deux demandes ensemble peuvent être
sans danger, et le code seul ne le dit pas.

Il se tait dans quatre cas :

- « lire, 404 si la ligne n'existe pas, la modifier », de loin la forme la plus courante : une ligne qui
  existe existe encore une seconde après ;
- la ligne cherchée l'est par une colonne unique : la base refuse la seconde ;
- la modification regarde de nouveau ce qui a décidé (`where status = 'free'`) ;
- un événement lance le workflow : deux événements d'une même commande au même instant sont rares, et un
  avertissement sur chaque workflow qui marque une commande ne serait plus lu. Le réglage y est aussi.

## Options écartées

- **Une transaction `serializable`** autour du workflow : un run durable s'étend sur plusieurs
  transactions, et une requête garderait la sienne ouverte pendant ses appels HTTP.
- **Un verrou de Postgres** (`pg_advisory_lock`) : il tient à une connexion, qu'un run endormi ne peut
  pas garder, et qu'une requête occuperait le temps d'attendre.
- **La concurrence de BullMQ** : les réveils peuvent se perdre ou se répéter, Valkey ne porte aucun état
  (ADR 0016).
- **Une limite de plusieurs runs à la fois** (« cinq au plus ») : personne ne l'a demandée. Le nom du
  réglage laisse la place d'une autre.

## Conséquences

- Le projet a une table de plus, `wf.turns`, et `wf.runs` une colonne et un index de plus, sans rien
  changer à ses lignes. Un projet qui existe les reçoit par la mise à jour du code de l'outil
  (ADR 0030), avec leur migration.
- Deux workflows qui écrivent la même table ne s'attendent pas : l'avertissement ne le voit pas non
  plus.
- Un run qui dort trois jours retient trois jours ceux qui le suivent. C'est le sens du réglage, et la
  page d'un run qui attend le dit.
- Le moteur de la plateforme (`packages/workflow`) n'a pas ce réglage : il évolue à part.
