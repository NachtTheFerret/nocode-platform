# 0012 — Fonctionnalités optionnelles

- Date : 5 novembre 2026
- Statut : acceptée

## Contexte

Le template livrait tout à chaque projet : les fichiers (RustFS), les images (imgproxy), le
bus (Valkey + BullMQ), le bot Discord et un exemple de notes qui les reliait ; bientôt
l'authentification et les sauvegardes. Beaucoup de projets n'en veulent qu'une partie. Retirer
une brique à la main était long et risqué : hors de ses propres dossiers, la brique fichiers
touchait 36 fichiers partagés, le bus 20, les images 17 et le bot 11.

On veut :

- choisir les fonctionnalités au démarrage d'un projet (`pnpm bootstrap`) ;
- en ajouter ou en retirer une plus tard ;
- récupérer les améliorations du template sans cherry-pick à la main.

## Décision

### Le cœur et les fonctionnalités

Le cœur est toujours là : l'API (sa santé et sa documentation), le front (une page qui affiche
l'état de l'API), Postgres avec ses deux rôles (le rôle en lecture seule sert à tout lecteur),
`schemas`, `env`, `logger`, `db`, Caddy, le test e2e et l'outillage. Il n'y a plus d'exemple :
un projet part d'une API vide.

Une fonctionnalité est ce qu'un projet prend ou laisse en bloc. Deux choses qui vont toujours
ensemble forment une seule fonctionnalité ; si l'une a un sens sans l'autre, on en fait deux.

| Fonctionnalité | Contenu                                                            | Dépend de |
| -------------- | ------------------------------------------------------------------ | --------- |
| `files`        | stockage RustFS, `POST /files`, `@repo/storage`, `@repo/files`     | rien      |
| `images`       | imgproxy, `/img`, `imageUrl` et `imageSrcSet`                      | `files`   |
| `queue`        | Valkey, BullMQ, `@repo/queue` (`defineJob`), la connexion de l'API | rien      |
| `bot`          | `apps/bot`                                                         | `queue`   |
| `email`        | `@repo/email`, Mailpit en dev (ADR 0013)                           | rien      |
| `auth`         | Better Auth, rôles, pages du front (ADR 0014)                      | rien      |
| `backups`      | restic en production (ADR 0015)                                    | rien      |
| `workflow`     | moteur de workflows durables, `@repo/workflow` (ADR 0016)          | `queue`   |

Le bus est une fonctionnalité dont le bot dépend, comme pourront en dépendre d'autres.
`defineJob` (validation à l'envoi et à la réception, cinq tentatives, refus immédiat quand
Valkey ne répond pas) remplace le job de l'ancien exemple.

### Le manifeste

`scripts/features/manifest.ts` décrit chaque fonctionnalité : sa description, celles dont elle
dépend, les chemins qu'elle possède (un chemin possédé par deux fonctionnalités n'existe
qu'avec les deux) et les dépendances qu'elle ajoute à chaque `package.json`, que le JSON ne
permet pas de marquer. Les entrées du catalog que plus aucun `package.json` n'utilise, modèles
des générateurs compris, sont retirées d'office.

Une pseudo-fonctionnalité `template` marque ce que seul le template contient : ses migrations et
les jobs de CI qui essaient les fonctionnalités. Aucun projet ne l'installe.

### Les marqueurs

Dans les fichiers partagés, le code d'une fonctionnalité est entouré de deux commentaires :

```ts
// feature:<nom>
import { FilesModule } from "#src/files/files.module";
// end feature:<nom>
```

`# feature:files` en YAML, dans les `.env.example`, le Caddyfile et les scripts shell ;
`<!-- feature:files -->` en Markdown ; `{/* feature:files */}` en JSX. Les blocs s'imbriquent.
Les configurations Turbo qui en ont besoin deviennent des `turbo.jsonc`.

Deux contraintes viennent d'oxfmt :

- il trie les imports et déplace un import avec le commentaire qui le précède : un import dans
  un bloc garde sa place triée, un bloc par import s'il le faut ;
- en Markdown, un commentaire HTML coupe une liste ou un tableau : un bloc entoure des
  paragraphes, des listes ou des tableaux entiers, avec une ligne vide autour de ses marqueurs.

Rendre un arbre de fichiers pour un ensemble de fonctionnalités, c'est retirer les chemins et
les blocs des autres, puis formater avec l'oxfmt du projet. Toutes les commandes reposent sur ce
rendu. Les marqueurs restent dans le projet : les commandes suivantes s'en servent. Un test de
`pnpm test` vérifie que chaque marqueur est fermé et nomme une fonctionnalité connue.

### Le fichier d'état

`template.json`, versionné à la racine du projet, dit ce qui est installé et depuis quelle
version du template :

```json
{ "version": "<commit du template>", "features": ["files", "images"] }
```

La version est un commit du template. `main` n'est jamais réécrit. Les commandes affichent la
version avec `git describe` : `v1.4.0`, ou `v1.4.0-3-g027145d` entre deux tags, une fois que le
template publie des tags `vX.Y.Z` ; ils arrivent dans les projets sous `template/`, à côté des
leurs.

Le template lui-même n'a pas de fichier d'état : c'est la source, avec toutes les
fonctionnalités.

### Les commandes

`pnpm features <commande>`, en TypeScript lancé par Node
([ADR 0009](0009-scripts-node-natif.md)) ; les scripts s'importent entre eux par `#scripts/*`,
car Node ne résout pas les imports sans extension. Elles ne commitent rien : aucun commit,
aucun revert, aucun merge. On relit le diff, puis on commite soi-même.

- `list` : les fonctionnalités, installées ou non, la version du template du projet et la
  dernière disponible.
- `add <nom>` : ajoute la fonctionnalité et celles dont elle dépend, à la version du projet,
  pas à la dernière : elle doit coller au cœur du projet. Puis `pnpm install`, la migration de
  ses tables, et `pnpm bootstrap`, qui complète les `.env`, démarre ses services et migre.
- `delete <nom>` : refuse si une fonctionnalité installée en dépend. Retire ses chemins, ses
  blocs (`.env` compris) et ses dépendances, puis lance `pnpm install`. Si elle a des tables,
  demande confirmation (ou `--yes`) : la migration générée les supprime, avec leurs données.
- `update [version]` : passe le projet entier, cœur et fonctionnalités, à la dernière version
  du template ou à celle donnée.

Écrire dans un fichier que le projet a modifié est une fusion à trois versions, faite fichier
par fichier par `git merge-file` :

- pour `add`, la base est le rendu sans la fonctionnalité, la cible le rendu avec ;
- pour `update`, la base est le rendu de l'ancienne version, la cible celui de la nouvelle.

Là où le projet et le template ont changé les mêmes lignes, des marqueurs de conflit restent
dans le fichier, et la commande liste les fichiers à résoudre. Un fichier que le projet a
supprimé reste supprimé. Git sert à lire les versions du template (`git fetch template`) et à
fusionner des fichiers, jamais à toucher l'historique du projet ; cela marche avec « Use this
template », qui crée un dépôt sans historique commun avec le template.

### Le bootstrap

Sur une copie neuve, `pnpm bootstrap [nom]` demande les fonctionnalités à garder, ou les prend
dans `--features files,images`, `all` ou `none`. Une copie est neuve quand elle n'a pas de
`template.json` et qu'elle sort de « Use this template » (un seul commit, pas un clone
superficiel), ou quand on passe `--features` ou `--template-version`. Le bootstrap :

- retrouve la version du template dont vient le projet : le commit du template qui a les mêmes
  fichiers, ou celui que donne `--template-version` ;
- retire les fonctionnalités écartées, et ce qui n'appartient qu'au template ;
- écrit `template.json` ;
- génère une migration initiale depuis le schéma gardé : un projet neuf n'a pas de base
  déployée. Sans table, le dossier des migrations garde un README, car l'API l'applique au
  démarrage.

Il enchaîne ensuite comme avant : `.env`, infrastructure, migrations. Relancé plus tard, sur un
clone neuf du projet ou dans le template, il ne touche pas aux fonctionnalités.

### Les migrations

Dans un projet, les migrations sont générées depuis son schéma, jamais copiées du template :
celles du template ne servent qu'au template. Les tables d'une fonctionnalité vivent dans leur
propre fichier (`packages/db/src/tables/`). `add`, `delete` et `update` lancent `db:generate`
quand le schéma a changé ; si drizzle-kit pose une question (une colonne renommée ?), on y
répond dans le terminal. Une fonctionnalité ne peut donc pas s'appuyer sur une migration écrite
à la main.

### La CI du template

Trois jobs, marqués `template` ([ADR 0007](0007-infra-en-ci.md)) :

- `features` : une matrice qui bootstrape le commit sans aucune fonctionnalité, avec chacune
  (et ses dépendances), puis avec toutes. Chaque cas passe le formatage, la vérification
  complète et l'e2e, puis construit sa pile de production et l'interroge à travers Caddy.
- `features-later` : un projet bootstrapé sans fonctionnalité les reçoit toutes par
  `features add`, et doit avoir les mêmes fichiers qu'un bootstrap avec toutes ; il les
  retire ensuite une à une, et doit avoir les mêmes fichiers qu'un bootstrap sans aucune.
  Seuls diffèrent les migrations et le lockfile : un paquet ajouté plus tard prend la dernière
  version que permet le catalog, comme toute dépendance ajoutée.
- `fresh-copy` : les fichiers du commit, dans un dépôt à eux d'un seul commit, comme après « Use
  this template ». Le bootstrap, sans option et dans un terminal, retrouve la version du template
  (servi par un dépôt local, avec un tag), pose la question et garde la réponse ; `list` et
  `update` atteignent le template, dont les tags restent sous `template/` ; une relance ne
  change aucun fichier suivi.

## Options écartées

- **Une branche par fonctionnalité, fusionnée à la demande.** Sans historique commun avec le
  template, la fusion échoue ou met chaque fichier en conflit. Il faudrait aussi fusionner
  chaque correction de `main` dans chaque branche, et les combinaisons de fonctionnalités ne
  seraient jamais testées ensemble.
- **Retirer par un commit, rajouter par `git revert`.** Brouille l'historique du projet, ne
  retrouve plus le commit après un squash ou un rebase, ramène le code de la création du
  projet, peut-être devenu incompatible avec son cœur, et ne sait pas mettre à jour.
- **Des générateurs (`turbo gen`) ou Copier.** Le code des fonctionnalités vivrait dans des
  modèles (Handlebars, Jinja) que rien ne lint ni ne teste, et le template ne serait plus un
  projet qui tourne tel quel. Copier inspire pourtant le modèle retenu : un fichier qui retient
  la version du template, et une mise à jour par fusion à trois versions.
- **Une mise à jour par fonctionnalité** (`update files`). Une fonctionnalité plus récente que
  le cœur du projet peut dépendre d'un changement du cœur : cette combinaison ne serait jamais
  testée. `update` passe donc tout le projet à une même version.
- **Un exemple optionnel** (les notes en fonctionnalité). Écarté : un projet part d'une API
  vide, et chaque fonctionnalité se teste par ses propres routes.

## Conséquences

- Les marqueurs ajoutent un peu de bruit dans les fichiers partagés, et restent dans les
  projets.
- Un fichier d'index qui peut ne rien exporter (`schemas`, schéma de `db`) garde un
  `export {}`, et une exception d'oxlint pour lui.
- `main` du template ne doit jamais être réécrit, ni ses tags de version, que `list` et
  `update` nomment.
- La CI du template ajoute un job par ensemble de fonctionnalités vérifié : plus longue, mais
  c'est elle qui garantit que chaque fonctionnalité se retire et s'ajoute proprement.
- Une mise à jour peut laisser des conflits à résoudre, comme un merge. La vérification
  complète dit ensuite si le projet tourne.
- `pnpm features update` remplace la section « Récupérer une amélioration du template » du
  README.
- Un projet créé avant ce système l'adopte en écrivant son `template.json` à la main. Sa
  première mise à jour aura plus de conflits.

## Suite

`email`, `auth`, `backups` et `workflow` ont été créées directement comme fonctionnalités,
chacune avec son ADR. `auth` sans `email` existe : l'adresse n'y est pas vérifiée, et les pages de mot de passe
oublié, qui appartiennent aux deux, partent.
