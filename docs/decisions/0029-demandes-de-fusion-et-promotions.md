# 0029. Les demandes de fusion et les promotions

Date : 15 décembre 2026. Statut : accepté le 15 décembre 2026 (« Oui, acceptée »).

Le propriétaire a choisi, pour J42 du test de jardinage du 13 décembre, une action qui promeut
`dev` vers `staging` puis vers `main` dans l'outil (option a). La demande allait plus loin : « tout
un système de merge, PR, etc. qui mirror git s'il y en a un ». La base décrite ici a été présentée au
propriétaire le 14 décembre, et acceptée (« okok »). Ses deux questions ouvertes ont reçu leur
réponse le 15 décembre : les hébergeurs autres que GitHub, et la façon de fusionner (voir
« Questions tranchées »). Cette ADR fixe le tout avant de construire. Le propriétaire l'a acceptée
telle qu'écrite le 15 décembre.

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

Le dépôt distant d'un projet est une adresse https et un jeton, chez n'importe quel hébergeur. L'outil
ne sait pas lequel : il ne fait que récupérer et pousser.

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

### La façon de fusionner : avance rapide, sinon commit de fusion

Une même règle vaut partout, que l'outil fusionne lui-même ou qu'il le demande à un hébergeur :

- **Avance rapide** quand la cible est un ancêtre de la source : la cible prend le commit de la
  source, sans nouveau commit.
- **Sinon, un commit de fusion**, qui a pour parents la cible et la source.
- **Jamais de squash ni de rebase.** Les deux réécrivent les commits : sur une promotion, `staging`
  recevrait des copies des commits de `dev`, pas les commits eux-mêmes. Git ne saurait plus qu'ils y
  sont : la promotion suivante remontrerait tous les anciens commits, et pourrait signaler des
  conflits sur un code identique. L'avance rapide et le commit de fusion gardent les mêmes commits
  sur les trois branches.

Chez un hébergeur, la règle prend la forme qu'il permet :

- **L'avance rapide** passe par la méthode de l'hébergeur quand il en a une. Sinon, l'outil pousse la
  branche cible au commit de la source, sans forcer, et l'hébergeur voit que la demande est
  fusionnée. C'est le cas de GitHub : son « Rebase and merge » recrée toujours les commits, même
  quand une avance rapide suffirait.
- **Les règles de l'hébergeur s'appliquent aussi à cette poussée.** Si elles la refusent, par exemple
  une branche protégée qui exige une demande, l'outil fusionne par un commit de fusion de
  l'hébergeur.
- **Un hébergeur qui interdit les commits de fusion,** quand l'avance rapide est impossible (GitLab
  réglé en « fast-forward only », GitHub limité au squash et au rebase) : l'outil ne contourne pas.
  Il affiche le refus et ce qu'il faut changer chez l'hébergeur.
- **Le détail de chaque API** (méthode d'avance rapide, demande vue fusionnée après une poussée) se
  vérifie à la construction de son reflet.

Regrouper les commits d'une branche de travail en un seul, en la fusionnant dans `dev`, pourra venir
plus tard en option. Jamais vers la branche d'un environnement.

### Quand l'outil fusionne lui-même

Sans dépôt distant, ou avec un serveur git sans interface (voir plus bas), l'outil tient les
demandes. Elles sont gardées dans une table de l'outil, `merge_requests` : projet, numéro dans le
projet, titre, source, cible, état, auteur, dates, et le commit de la fusion.

L'exécuteur fusionne sans extraire les fichiers, dans le dépôt nu :

- **L'avance rapide** déplace la branche cible.
- **Le commit de fusion** : `git merge-tree --write-tree` calcule l'arbre fusionné, et
  `git commit-tree` écrit le commit avec ses deux parents. Son auteur est la personne qui fusionne.
- **Un conflit refuse la fusion.** L'outil nomme les fichiers en cause et n'écrit rien. On le
  règle sur la source, dans l'outil ou ailleurs, et la demande se met à jour seule.
- **La cible n'avance que si elle n'a pas bougé** (`update-ref` avec son ancienne valeur). Deux
  fusions simultanées ne se marchent pas dessus : la seconde est refusée et relit la demande.
- **Une cible absente est créée** au commit de la source. Une première promotion vers `staging` fait
  ainsi la branche qui manquait.

### Régler un conflit

Ajouté le 15 décembre 2026 (K27 du troisième test de jardinage, choix du propriétaire). Les conflits
d'une demande ouverte se règlent dans l'outil, fichier par fichier : garder la source, garder la
cible, ou écrire le texte à partir des deux versions réunies.

- **Le commit va sur la source**, pas sur la cible : un commit de fusion de la cible dans la source,
  comme un développeur le ferait sur sa machine. La demande avance ensuite sans nouveau commit, ses
  vérifications passent avant la fusion, et la cible ne bouge que par la demande.
- **Tous les fichiers d'un coup.** Un fichier laissé en conflit, ou qui garde les marques de git,
  fait tout refuser : la branche n'a jamais un conflit à moitié réglé.
- **Pas sur la branche d'un environnement protégé,** qui ne reçoit ses changements que par une
  demande. De `staging` vers `main`, on part d'une branche faite de `staging`.
- **Un conflit d'un seul fichier.** Un dossier à la place d'un fichier, ou un fichier renommé des
  deux côtés, donne plusieurs chemins pour un même conflit : l'outil le dit, et ne le règle pas.

### Vérifier les migrations avant de fusionner

Ajouté le 15 décembre 2026 (K29 du troisième test de jardinage, choix du propriétaire). Deux branches
qui ajoutent la même colonne se fusionnent sans conflit : chacune a sa migration, dans son dossier.
Le premier déploiement découvrait l'échec. L'exécuteur rejoue maintenant les migrations que la fusion
laisserait :

- **Sur une base vide et temporaire** du Postgres de Dev (`DEV_DATABASE_URL`), avec un rôle fait pour
  elle, qui n'atteint aucune autre base. Les deux sont supprimés ensuite.
- **Dans l'ordre d'un déploiement :** les migrations de la cible, puis les nouvelles, en une seule
  transaction comme drizzle. Puis dans l'ordre d'une base neuve, celui des noms, s'il est différent.
- **Un avertissement, jamais un refus.** La page nomme la migration qui échoue et ce que dit
  Postgres, et « Fusionner » le rappelle. Sans Postgres pour Dev, elle dit que rien n'est vérifié.
- **Les tables sont vides :** ce qu'une migration ferait aux lignes déjà là reste dit par les
  avertissements du commit.

### Supprimer une branche

Ajouté le 15 décembre 2026 (K32 du troisième test de jardinage, choix du propriétaire). Une branche
de travail fusionnée restait dans les listes, et dans l'outil rien ne la supprimait. Sa suppression
est proposée sur la page de la demande qui l'a fusionnée, et dans Réglages → Dépôt :

- **Jamais la branche d'un environnement,** ni la branche par défaut, ni celle qu'une demande ouverte
  utilise.
- **Sur le dépôt distant aussi, et d'abord là-bas.** Il est la référence : une branche supprimée
  seulement dans l'outil reviendrait à la récupération suivante. Elle n'y est supprimée que si elle
  est au commit lu (`--force-with-lease`).
- **Ce qui se perdrait est dit avant.** Quand une autre branche a tous ses commits, une confirmation
  suffit. Sinon, l'outil liste les commits qu'elle seule a, et demande de taper son nom.
- **Ses brouillons restent,** comme ceux de toute branche disparue (ADR 0019).

### Avec un hébergeur : de vraies demandes, reflétées

L'outil reflète les demandes de ces hébergeurs, chacun avec son API :

| Hébergeur                                   | Ses demandes   |
| ------------------------------------------- | -------------- |
| GitHub, github.com ou GitHub Enterprise     | pull requests  |
| GitLab, gitlab.com ou auto-hébergé          | merge requests |
| Gitea et Forgejo, auto-hébergés             | pull requests  |
| Serveur git sans interface (https et jeton) | aucune         |

Bitbucket et les autres viendront à la demande.

**Le type de l'hébergeur** se déduit de l'adresse quand elle le dit (github.com, gitlab.com).
Sinon, l'API de l'outil interroge l'adresse, avec le jeton, pour le reconnaître. Il s'affiche dans
Réglages → Dépôt, « Hébergeur : GitLab (reconnu) », et se corrige à la main. Un hébergeur que
l'outil ne reconnaît pas est traité comme un serveur git sans interface. Ses protections de branche
s'appliquent alors à la poussée : si elles exigent une demande, la poussée est refusée, et l'outil le
dit.

Avec un hébergeur qui a des demandes, il reste la seule référence. L'outil ne garde rien qui puisse
en diverger :

- **Ouvrir** crée la demande chez l'hébergeur.
- **La liste et chaque demande sont relues chez l'hébergeur** à chaque ouverture de la page : état,
  commits, fichiers, possibilité de fusionner. Il n'y a pas de webhook, car l'outil n'est pas
  toujours joignable depuis l'hébergeur. Les demandes ouvertes directement chez lui y paraissent
  aussi.
- **« Fusionner » passe par l'hébergeur,** selon la façon de fusionner décrite plus haut. Ses règles
  de protection et ses vérifications s'appliquent, et son refus est affiché tel quel. L'outil
  récupère ensuite la branche cible.
- **Le jeton du dépôt** doit pouvoir ouvrir et fusionner des demandes. Le texte du champ dit le droit
  à donner chez l'hébergeur choisi. Un jeton qui ne le peut pas est dit à la première demande, sans
  rien casser du reste.
- **Les appels à l'hébergeur partent de l'API de l'outil**, qui garde le jeton scellé. L'exécuteur ne
  fait que git. Un hébergeur auto-hébergé doit être joignable depuis le serveur de l'outil, comme
  pour pousser.
- **Les relectures, les commentaires ligne à ligne et les approbations** restent chez l'hébergeur.
  Un lien « Ouvrir sur GitLab » (ou GitHub, Gitea, Forgejo) y mène. Un miroir des commentaires dans
  les deux sens est fragile, et l'hébergeur les fait déjà.

Avec un serveur git sans interface, l'outil fusionne lui-même, comme sans dépôt distant, puis pousse
la branche cible. La poussée n'est jamais forcée : si la branche a bougé sur le serveur, ou si un
hook la refuse, l'outil affiche le refus, récupère la branche, et la demande se met à jour.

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
- **Une demande fusionnée garde ses onglets**, sauf les vérifications : l'outil note les commits où
  étaient ses deux branches, et y relit ce qu'elle a apporté. Celle d'un hébergeur se relit chez lui.
- **Le bouton de promotion** sur le tableau de bord de Staging et de Production.
- **Réglages → Dépôt** dit l'hébergeur, et son tableau « Branches des environnements » signale une
  branche absente : « absente : créée à la première promotion ».

## Ordre de construction

1. **L'exécuteur** compare deux branches (commits, fichiers, migrations) et fusionne : avance
   rapide, commit de fusion, conflit, cible absente, poussée vers un serveur git sans interface.
2. **L'API** ajoute la table `merge_requests` et ses routes, et reconnaît l'hébergeur d'un dépôt.
   Les demandes servent les projets sans dépôt distant et ceux d'un serveur git sans interface.
3. **La console** ajoute la liste, la page d'une demande, les boutons de promotion, l'hébergeur et la
   branche absente dans les réglages.
4. **Le reflet de GitHub.**
5. **Le reflet de GitLab.**
6. **Le reflet de Gitea et de Forgejo.**

Chaque étape fait sa PR et reste utilisable seule. Tant que le reflet de son hébergeur n'existe pas,
une demande n'est pas proposée dans un projet relié à cet hébergeur : l'outil renvoie à
l'hébergeur. Il ne fusionne pas lui-même à sa place : la fusion se ferait hors des demandes et des
relectures de l'hébergeur.

## Questions tranchées

Le propriétaire a répondu le 15 décembre :

- **Les autres hébergeurs :** « Oui d'autres hébergeurs que github peuvent être utilisé, gitlab,
  selfhosted, etc... ». D'où le tableau des hébergeurs, le type reconnu dans les réglages, et le
  serveur git sans interface traité comme un projet sans dépôt distant, puis poussé.
- **La façon de fusionner :** l'avance rapide, sinon un commit de fusion, jamais de squash ni de
  rebase. Le propriétaire l'a fait écrire telle que proposée (« Oui, écris-les »).

## Conséquences

- La table `merge_requests` est la première donnée de l'outil sur le code lui-même, hors brouillons.
  Elle ne garde que les demandes des projets sans dépôt distant, ou reliés à un serveur git sans
  interface.
- La table `repositories` garde l'hébergeur de chaque dépôt, reconnu ou choisi.
- L'image de l'outil demande git 2.38 ou plus récent, pour `merge-tree --write-tree`. Debian 13 en
  fournit une version plus récente.
- Le jeton d'un dépôt chez un hébergeur demande un droit de plus. Un jeton existant continue de
  servir pour pousser et récupérer, mais il ne pourra pas ouvrir de demande tant qu'il n'est pas
  remplacé.
- La protection d'une branche d'environnement prend tout son sens : sans dépôt distant, la demande de
  fusion est le seul chemin vers Staging et Production.
- Chaque hébergeur ajouté est un reflet de plus à tenir, et son API peut changer : un reflet cassé ne
  doit empêcher ni de récupérer ni de pousser.
