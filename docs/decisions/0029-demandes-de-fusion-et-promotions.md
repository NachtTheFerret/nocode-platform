# 0029. Les demandes de fusion et les promotions

Date : 15 décembre 2026. Statut : proposée.

Le propriétaire a choisi, pour J42 du test de jardinage du 13 décembre, une action qui promeut
`dev` vers `staging` puis vers `main` dans l'outil (option a). La demande allait plus loin : « tout
un système de merge, PR, etc. qui mirror git s'il y en a un ». La base décrite ici a été présentée au
propriétaire le 14 décembre, et acceptée (« okok »). Cette ADR la fixe avant de construire. Elle
reste proposée tant que le propriétaire ne l'a pas acceptée telle qu'écrite.

## Contexte

Chaque projet a quatre environnements fixes (ADR 0020, lot 2 G6) :

| Environnement | Branche par défaut                         | Protégé |
| ------------- | ------------------------------------------ | ------- |
| Local         | `dev`                                      | non     |
| Dev           | `dev`                                      | non     |
| Staging       | `staging`                                  | oui     |
| Production    | `main` (J7 : la branche principale saisie) | oui     |

Une branche protégée s'ouvre en lecture seule dans l'éditeur. Le test du 13 décembre (J42) l'a
montré :

- **Rien ne fait avancer une branche protégée.** `staging` et `main` restent au commit de leur
  création.
- **Avec un dépôt distant,** le développeur fusionne chez son hébergeur. L'outil récupère ensuite la
  branche.
- **Sans dépôt distant,** le code ne vit que sur le serveur d'exécution. Aucune action ne mène le
  code de `dev` vers Staging ou Production.
- **Une branche d'environnement absente** (`staging`, dans un projet qui n'a que `dev` et `main`)
  n'est signalée nulle part.

## Décision

### Une seule notion : la demande de fusion

Une demande de fusion fait entrer une branche source dans une branche cible. Elle est ouverte,
puis fusionnée ou fermée. Une promotion est une demande de fusion de la branche d'un environnement
vers celle du suivant : `dev` vers `staging`, puis `staging` vers `main`. Elle a son propre bouton,
sur le tableau de bord de Staging et de Production : « Promouvoir `dev` vers Staging ». Ce bouton
ouvre la demande déjà remplie.

Chaque demande montre ce qui va changer, avant toute fusion :

- **Les commits qui partent :** ceux de la source qui ne sont pas dans la cible.
- **Les fichiers changés**, avec leur diff depuis l'ancêtre commun, lus dans l'éditeur.
- **Les migrations** que la cible n'a pas encore. Celles qui suppriment ou changent un type sont
  signalées, avec les avertissements que l'exécuteur donne déjà au commit (#260).
- **Les vérifications de la source**, celles de la barre de l'éditeur (#207).

### Sans dépôt distant : l'outil fusionne lui-même

L'outil tient le dépôt, donc il tient aussi les demandes. Elles sont gardées dans une table de
l'outil, `merge_requests` : projet, numéro dans le projet, titre, source, cible, état, auteur,
dates, et le commit de la fusion.

L'exécuteur fusionne sans extraire les fichiers, dans le dépôt nu :

- **Avance rapide** quand la cible est un ancêtre de la source : la cible prend le commit de la
  source.
- **Sinon, un commit de fusion.** `git merge-tree --write-tree` calcule l'arbre fusionné, et
  `git commit-tree` écrit le commit avec ses deux parents. Son auteur est la personne qui fusionne.
- **Un conflit refuse la fusion.** L'outil nomme les fichiers en cause et n'écrit rien. Résoudre un
  conflit dans l'outil viendra plus tard. En attendant, on corrige la source, et la demande se met à
  jour seule.
- **La cible n'avance que si elle n'a pas bougé** (`update-ref` avec son ancienne valeur). Deux
  fusions simultanées ne se marchent pas dessus : la seconde est refusée et relit la demande.
- **Une cible absente est créée** au commit de la source. Une première promotion vers `staging` fait
  ainsi la branche qui manquait.

### Avec GitHub : une vraie PR, reflétée

Avec un dépôt distant sur GitHub, une demande de fusion est une PR de GitHub. GitHub reste la seule
référence, et l'outil ne garde rien qui puisse en diverger.

- **Ouvrir** crée la PR sur GitHub.
- **La liste et chaque demande sont relues sur GitHub** à chaque ouverture de la page : état,
  commits, fichiers, possibilité de fusionner. Il n'y a pas de webhook, car l'outil n'est pas
  toujours joignable depuis GitHub. Les PR ouvertes directement sur GitHub y paraissent aussi.
- **« Fusionner » passe par GitHub.** Ses règles de protection et ses vérifications s'appliquent, et
  son refus est affiché tel quel. L'outil récupère ensuite la branche cible.
- **Le jeton du dépôt** doit pouvoir ouvrir et fusionner des PR. Le texte du champ le dit (« Pull
  requests : lecture et écriture »). Un jeton qui ne le peut pas est dit à la première demande, sans
  rien casser du reste.
- **Les appels à GitHub partent de l'API de l'outil**, qui garde le jeton scellé. L'exécuteur ne fait
  que git.
- **Les relectures, les commentaires ligne à ligne et les approbations** restent sur GitHub. Un lien
  « Ouvrir sur GitHub » y mène. Un miroir des commentaires dans les deux sens est fragile, et GitHub
  les fait déjà.

### Les garde-fous

- **`staging` et `main` restent en lecture seule** dans l'éditeur. Seule une fusion les fait avancer.
- **Fusionner vers la branche d'un environnement protégé** demande son nom, comme les actions sur ses
  runs (ADR 0028). Fusionner vers une autre branche demande une confirmation simple.
- **Les migrations destructives** de la demande sont rappelées dans la confirmation.
- **Une promotion ne déploie rien.** Elle fait avancer une branche. Staging et Production restent
  déployés par le développeur (ADR 0020). Le tableau de bord d'un environnement non déployé dira
  comment faire, dans un travail à part.

### Dans la console

- **Une page « Demandes de fusion »** dans le projet, sous « Vue du projet » : les demandes ouvertes
  d'abord, puis les fusionnées et les fermées.
- **Une page par demande :** ses quatre onglets (commits, fichiers, migrations, vérifications),
  « Fusionner » et « Fermer ».
- **Le bouton de promotion** sur le tableau de bord de Staging et de Production.
- **Le tableau « Branches des environnements »** (Réglages → Dépôt) signale une branche absente :
  « absente : créée à la première promotion ».

## Ordre de construction

1. **L'exécuteur** compare deux branches (commits, fichiers, migrations) et fusionne : avance
   rapide, commit de fusion, conflit, cible absente.
2. **L'API** ajoute la table `merge_requests` et ses routes, pour un projet sans dépôt distant.
3. **La console** ajoute la liste, la page d'une demande, les boutons de promotion et la branche
   absente signalée.
4. **Le reflet de GitHub.**

Chaque étape fait sa PR et reste utilisable seule. Sans l'étape 4, une demande d'un projet relié à
GitHub n'est pas proposée : l'outil renvoie à GitHub.

## Questions ouvertes

- **Les autres hébergeurs** (GitLab, Gitea, Bitbucket) : l'outil fusionne-t-il lui-même puis pousse,
  au risque de contourner leurs règles ? Ou renvoie-t-il à l'hébergeur tant que son reflet n'existe
  pas ? Proposition : renvoyer à l'hébergeur, comme pour GitHub avant l'étape 4.
- **La façon de fusionner sur GitHub** (commit de fusion, squash, rebase) : celle que le dépôt
  permet, le commit de fusion d'abord ? Proposition : oui.

## Conséquences

- La table `merge_requests` est la première donnée de l'outil sur le code lui-même, hors brouillons.
  Elle ne garde que les demandes des projets sans dépôt distant.
- L'image de l'outil demande git 2.38 ou plus récent, pour `merge-tree --write-tree`. Debian 13 en
  fournit une version plus récente.
- Le jeton d'un dépôt GitHub demande un droit de plus. Un jeton existant continue de servir pour
  pousser et récupérer, mais il ne pourra pas ouvrir de PR tant qu'il n'est pas remplacé.
- La protection d'une branche d'environnement prend tout son sens : sans dépôt distant, la demande de
  fusion est le seul chemin vers Staging et Production.
