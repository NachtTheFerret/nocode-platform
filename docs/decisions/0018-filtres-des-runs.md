# 0018. Filtrer les runs : la révision 3, la barre de requête et les vues

Date : 12 novembre 2026. Statut : accepté.

## Contexte

Le lot 2 de la console (conception, phase 3, étape 2) : trouver des runs parmi des milliers. Jusqu'ici,
l'API d'administration ne filtrait que par un workflow et un statut, du plus récent au plus ancien.
Le propriétaire a choisi :

- une barre de requête en texte et des facettes liées, qui écrivent la même requête ;
- des vues enregistrées dans l'outil, par projet, partagées tant qu'il n'y a pas de comptes.

Les décisions de la conception tiennent : Postgres reste la source de vérité, et les tables `wf` ne
changent pas.

## Décision

### La révision 3 de l'API d'administration

`GET /admin/v1/runs` prend, en plus de `after` et `limit` :

| Paramètre                    | Ce qu'il garde                                                               |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `workflow`                   | un slug, ou plusieurs séparés par des virgules                               |
| `status`                     | un statut, ou plusieurs séparés par des virgules                             |
| `version`                    | une version                                                                  |
| `from`, `to`                 | lancés à partir de cet instant, avant cet instant                            |
| `minDuration`, `maxDuration` | en millisecondes, du début à la fin, ou à maintenant s'il tourne encore      |
| `error`                      | des mots de son erreur (son nom, son message), sans tenir compte de la casse |
| `step`                       | il a une étape de cette clé                                                  |
| `input`                      | des mots de son entrée, sans tenir compte de la casse                        |
| `sort`, `order`              | `createdAt` ou `duration`, `desc` ou `asc`                                   |

Le curseur reste l'id du dernier run de la page. La page suivante part de ce qui trie ce run, puis de son id.

`GET /admin/v1/runs/facets` compte les runs d'un filtre par statut, par workflow et par version. Chaque
dimension se compte sans sa propre condition : une facette dit ce que la choisir donnerait.

`meta` annonce la révision 3 avec `runs.filters` et `runs.facets`.

Sans index nouveau, les mots et la durée se lisent sur les lignes (ILIKE sur le texte du JSON, `extract`
sur les dates). Ce sont des parcours des runs que les autres conditions gardent, sous la limite de 4 s
du pool en lecture seule. Une période les borne : la console en met une par défaut aux recherches de
texte.

### L'outil

L'outil vérifie chaque valeur, puis la relaie telle quelle. Un projet qui ne sert pas `runs.filters`
répondrait comme si rien n'était demandé. Quand on lui demande ce que seule la révision 3 lit, l'outil
répond donc `outdated` (« régénérez le projet ») : plusieurs workflows ou statuts, une condition après
eux, un tri. Un seul workflow et un seul statut passent encore, comme avant.

### La console

La requête s'écrit en mots :

`statut:échoué,en-cours workflow:ship-order version:2 depuis:24h durée:>5s étape:label erreur:"timeout" tri:long dupont`

- Les clés et les statuts sont en français. Leurs noms anglais sont aussi acceptés.
- Les mots sans clé cherchent dans l'entrée.
- `depuis` et `avant` prennent une durée (`30m`, `24h`, `7j`) ou une date.
- `durée` prend `>5s`, `<1m` ou `2s..10s`.
- `tri` prend `récent`, `ancien`, `long` ou `court`.

Les facettes au-dessus du tableau écrivent la même requête. La barre et les facettes disent toujours
la même chose.

L'adresse garde un paramètre par condition (`workflow`, `status`, `since`…) : les liens d'avant
restent valables. Une période relative reste relative, l'outil la résout au moment de la lecture.

### Les vues enregistrées

Une table `saved_views` de l'outil garde, par projet, un nom et les conditions d'une liste de runs. Elles
valent dans chaque environnement du projet. Tant qu'il n'y a pas de comptes, tous ceux qui ouvrent
l'outil les partagent ; avec les comptes, elles deviendront personnelles ou partagées.

## Conséquences

- Un projet généré avant la révision 3 garde sa liste. La console lui montre les conditions qu'il lit,
  et dit de le régénérer pour les autres.
- Le tri par durée et la recherche de mots sans période parcourent tous les runs. Sur une grande base,
  ils peuvent dépasser les 4 s : la console le dit et propose de borner la période.
