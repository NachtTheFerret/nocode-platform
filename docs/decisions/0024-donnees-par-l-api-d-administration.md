# 0024. Les données d'un projet, lues et écrites par son API d'administration

Date : 8 décembre 2026. Statut : accepté (lot 9 du grand test, planche F-base-de-donnees). Ajoute les
révisions 6, 7 et 15 de l'API d'administration (`docs/nocode/conception.md`, section 7, étape 10).

## Contexte

La page Base de données d'un environnement ne montre que le moteur. Le grand test demande trois
onglets : Données (une grille par table, des filtres, une ligne en formulaire ou en JSON, créer,
modifier, supprimer), MCD (les tables et leurs relations) et Moteur (la page d'aujourd'hui).

L'outil ne touche jamais la base d'un projet : il lit son API d'administration (`/admin/v1`), avec la
clé de chaque environnement, et Local depuis le navigateur (ADR 0020). Jusqu'ici, cette API ne fait
que lire, sur un pool en lecture seule.

## Décision

### La révision 6 : `tables`

- **Les tables sont celles du code**, que `@repo/db` exporte, du schéma `public` seulement : celles
  du moteur (`wf`) se lisent par les runs, jamais en lignes. Une table que le code ne déclare pas
  n'existe pas pour l'API ; une colonne non plus.
- `GET /admin/v1/tables` décrit chaque table : ses colonnes (nom, type Postgres, `NOT NULL`, valeur
  par défaut, clé primaire), sa clé primaire, ses clés étrangères. Et dit si l'écriture est ouverte.
- `GET /admin/v1/tables/:table/rows` lit une page (50 lignes, 100 au plus), triée par une colonne
  puis par la clé primaire, avec des filtres (égal, différent, plus petit, plus grand, contient,
  vide, rempli), et le nombre de lignes qu'ils gardent.
- `POST`, `PATCH` et `DELETE` sur la même adresse ajoutent une ligne, changent celle qu'une clé
  nomme, suppriment celles que des clés nomment (100 au plus). Une table sans clé primaire se lit
  seulement.
- **Chaque valeur est un paramètre** converti dans le type de sa colonne par Postgres
  (`$1::uuid`) : une valeur s'écrit comme dans du SQL, et une valeur fausse, une clé étrangère ou un
  `NOT NULL` sont refusés avec les mots de Postgres (400). Les noms viennent du code, jamais du
  client.
- **Les écritures ont un pool à elles** (2 connexions, 4 s), à côté du pool en lecture seule.

### La révision 7 : `tables.values`

Ajoutée le même jour, pour les champs spécialisés du formulaire d'une ligne (P15 du grand test) :
une colonne dont le code liste les valeurs les donne dans `values`, et la console la saisit par une
liste déroulante. Le code les liste de deux façons : un `pgEnum`, que Postgres garde et vérifie, ou
un `text({ enum })`, comme le générateur écrit une liste d'une définition, que seul le code connaît.
Pour la seconde, l'API d'administration ne vérifie pas une valeur écrite : Postgres l'accepte, comme
tout texte. Un projet de révision 6 ne donne pas `values` : la console saisit alors ces colonnes en
texte, sans rien lui demander de plus.

### La révision 15 : `rows.in`, `rows.batch`, `tables.onDelete`

Ajoutée le 14 décembre 2026 pour l'onglet Données (test de jardinage du 13 décembre, J9 à J11) :

- **`rows.in`** : un filtre `in`, dont la valeur est une liste de 1 à 100 valeurs, chacune lue dans
  le type de la colonne. La console lit ainsi en une requête les lignes qu'une page d'une autre
  table vise (le nom d'un client à côté de son identifiant), et compte celles qui visent des lignes
  qu'on va supprimer.
- **`tables.onDelete`** : chaque clé étrangère dit ce que la suppression de la ligne visée fait à
  ses lignes, comme le code le déclare (`cascade`, `set null`…, `no action` quand il ne dit rien).
  La console le dit avant de supprimer.
- **`rows.batch`** : `POST /admin/v1/tables/:table/rows/batch` ajoute de 1 à 100 lignes, toutes ou
  aucune, dans une transaction. Une instruction par ligne, pour que le refus dise laquelle
  (« Row 3: … ») : une seule instruction de plusieurs lignes ne le dirait pas.

Un projet d'avant la révision 15 : l'outil refuse ces demandes (424 `outdated`) sans les lui
envoyer, et la console fait sans elles : les identifiants sans le nom de leur ligne, une
suppression sans compte, et l'ajout en lot dit de régénérer le projet.

### Qui peut écrire

- **Dans le projet :** l'écriture est ouverte en développement, et fermée en production, sauf si
  `ADMIN_DATA_WRITES=on` l'ouvre (`off` la ferme partout). Fermée, elle répond 403. L'exécuteur
  l'ouvre pour Dev, qui tourne en production.
- **Dans l'outil :** un environnement protégé est en lecture seule (« Lecture seule : environnement
  protégé »), même si son projet ouvre l'écriture : l'API de l'outil refuse.

### Hors de cette décision

Les événements de table (`orders.inserted`…), que la planche montre sous la grille : ils changent le
moteur, et viennent avec l'étape 10 de la feuille de route.

## Conséquences

- La clé d'administration d'un environnement où l'écriture est ouverte écrit ses données : elle se
  garde comme un mot de passe de la base.
- Un projet de révision 5 ou moins n'a pas d'onglets Données ni MCD : la page dit de le mettre à
  jour.
