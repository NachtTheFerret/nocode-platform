# 0026. Les statistiques des runs, par l'API d'administration

Date : 9 décembre 2026. Statut : accepté (lot 4 des retours du grand test). Ajoute la révision 8 de
l'API d'administration ; c'est ce que la conception appelait « la révision 4 » (section 7, étape 2,
lot 3), un numéro pris depuis par `meta.branch`.

## Contexte

La console compte déjà les runs d'un environnement : `workflows` donne, par workflow, les runs pas
finis et ceux des dernières 24 heures, et les facettes (révision 3) comptent ce que garde un filtre.
Aucune de ces lectures ne dit comment les runs se répartissent dans le temps, combien de temps ils
durent, quelle étape est lente ni quelles erreurs reviennent. Le tableau de bord (« Graphiques »),
le Monitoring et les remarques P5, P6 et P13 du grand test le demandent.

Lire tous les runs d'une période pour les compter dans le navigateur ne tient pas : 100 runs par page
au plus, et un projet en lance des milliers par jour. Le compte se fait donc dans le projet, par
Postgres, et l'outil ne relaie que le résultat.

## Décision

### La révision 8 : `stats`

Quatre lectures, en `GET`, sur le pool en lecture seule (4 s) :

- `GET /admin/v1/stats/runs` : les runs lancés dans chaque intervalle, par workflow et par issue
  (terminé, échoué, annulé, pas fini : en file, en cours, endormi, en attente d'un événement, en pause).
- `GET /admin/v1/stats/durations` : la durée des runs finis, par intervalle de leur lancement, en
  p50, p95 et p99, totale et active, et les mêmes sur toute la période.
- `GET /admin/v1/stats/steps` : les étapes du code les plus lentes de la période, par leur p95.
- `GET /admin/v1/stats/errors` : les runs échoués dans la période, regroupés par workflow, par
  l'étape qui a échoué et par leur erreur, les groupes les plus nombreux d'abord, chacun avec son
  compte par intervalle.

### La période

- **`from` est exigé, `to` vaut maintenant** par l'horloge de Postgres, comme le reste de l'API :
  l'horloge du navigateur et celle du serveur de l'outil ne comptent pas.
- **L'intervalle vaut 5 minutes, une heure ou un jour** (`bucket`, une heure par défaut). Les
  intervalles partent de `from` : la console qui les veut sur ses heures ou ses jours donne un `from`
  qui en est un, dans le fuseau de l'utilisateur. Un jour fait 24 heures : au changement d'heure, les
  intervalles se décalent d'une heure sur la journée, ce qu'un graphique ne montre pas.
- **750 intervalles au plus** : 30 jours tiennent par heure, deux jours et demi par 5 minutes. Au-delà,
  et pour une fin avant le début, le projet répond 400 avec ce qui ne va pas.
- **`workflow`** restreint à un ou plusieurs workflows (des slugs, séparés par des virgules), comme
  les filtres de la révision 3.

### Ce qui compte

- **Un run compte à son lancement** (`created_at`) pour les lancements et les durées, et **à son échec**
  (`finished_at`) pour les erreurs : un run lancé la veille qui échoue aujourd'hui est une erreur
  d'aujourd'hui.
- **La durée active retire les pauses** : le temps de chaque sommeil et de chaque attente, de son
  début à sa fin, ou à la fin du run s'il n'a pas fini (une attente abandonnée). Elle ne descend pas
  sous zéro : l'horloge de Postgres peut reculer un peu dans Docker.
- **Seuls les runs terminés ou échoués ont une durée** : un run annulé dit quand quelqu'un l'a
  arrêté, pas combien de temps le travail prend. Un intervalle sans run fini n'a pas de percentile
  (`null`), jamais un zéro. Les percentiles sont interpolés (`percentile_cont`).
- **Une étape compte une fois quel que soit son tour** : `log#2` est `log`. Les sommeils, les
  attentes, les compensations (`undo:`) et les émissions n'en sont pas : ce ne sont pas des étapes du
  code. Seules les étapes finies, terminées ou échouées, des runs lancés dans la période comptent.
- **Une erreur se range par son workflow, son étape, son nom et les 300 premiers caractères de son
  message.** Son étape est la dernière étape échouée du run, hors compensations ; aucune quand le
  run a échoué hors d'une étape. La réponse donne aussi le nombre de runs échoués et de groupes, dont
  elle ne montre que les premiers (10 par défaut, 50 au plus, comme les étapes).

### Dans l'outil

L'outil relaie chaque lecture comme celles de la révision 3 : sa requête vérifiée avant d'être
envoyée (une période sans début, un intervalle inconnu, plus de 50 lignes : 400 sans rien demander),
puis telle quelle ; un projet d'avant la révision 8 répond 502 `outdated`, et un 400 du projet est
relayé avec ses mots. Le navigateur fait de même pour Local (ADR 0020).

### Hors de cette décision

- **Les graphiques** de la console : le tableau de bord, le Monitoring et les remarques P5, P6 et
  P13 viennent ensuite, sur ces lectures.
- **« Masquer des statistiques »** d'un workflow (ADR 0022) : un réglage de l'outil, gardé par
  projet, qui ne change rien à l'API.
- **Une table de comptes tenue à l'avance** : les lectures comptent à la demande, sur les index des
  runs (`created_at` ; `workflow_id, created_at` ; `workflow_id, finished_at` des échecs). Si une période longue dépasse les 4 s du pool sur
  un vrai projet, une table de comptes par heure viendra avec sa propre décision.

## Conséquences

- Un projet généré avant cette révision continue de répondre : la console le dit (« Le projet ne compte
  pas ses runs dans le temps », avec la révision à régénérer) et n'affiche pas ses graphiques.
- Les statistiques suivent la base du projet : un run purgé ne compte plus.
- Les durées et les intervalles s'appuient sur l'horloge de Postgres ; un projet dont l'horloge
  recule peut montrer une durée active nulle, jamais négative.
