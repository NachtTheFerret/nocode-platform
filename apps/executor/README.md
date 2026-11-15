# @repo/executor

Le serveur d'exécution de l'outil ([ADR 0020](../../docs/decisions/0020-environnements-executeur-et-conventions.md)) :
il tient le dépôt git de chaque projet, et plus tard son Dev. App NestJS 12, construite par le
CLI Nest avec Rspack, comme l'API.

Seule l'API l'appelle, avec le secret `EXECUTOR_SECRET` en `Authorization: Bearer` : sans lui,
401 ; tant qu'il n'est pas défini, 503 sur toute action. Il n'exécute aucune commande que
l'API choisit : chaque route est une suite fixe de commandes git.

## Les espaces de travail

Chaque projet a un dossier, `WORKSPACES_DIR/<id du projet>`, avec un dépôt git nu,
`repo.git` : chaque branche se lit et reçoit des commits sans checkout, et deux actions sur deux
branches ne se marchent pas dessus.

| Route (`/v1/projects/:projectId/…`) | Action                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| `PUT workspace`                     | Crée l'espace : dépôt vide sur sa branche par défaut, ou les branches d'un dépôt distant       |
| `GET workspace`, `DELETE workspace` | Sa branche par défaut, son dépôt distant et ses branches ; le supprime                         |
| `POST branches`                     | Crée une branche depuis une autre, poussée s'il y a un dépôt distant                           |
| `GET tree`, `GET file`              | Le contenu d'un dossier, d'un fichier (texte UTF-8, sinon binaire sans contenu ; 2 Mo au plus) |
| `POST commits`                      | Écrit des fichiers et en supprime, en un commit, puis le pousse                                |
| `POST status`                       | Le blob de chaque chemin à la tête d'une branche : les brouillons qu'elle a dépassés           |
| `POST merges`                       | Un brouillon fusionné à trois avec le fichier de la tête (`git merge-file`), conflits marqués  |
| `POST fetch`                        | Reprend les branches du dépôt distant : il fait référence                                      |
| `PUT remote`                        | Relie un dépôt distant vide à un projet qui n'en avait pas, et y pousse toutes ses branches    |

- Un commit dit sur quel commit il a été préparé (`parent`) : si la branche a bougé depuis, 409,
  et rien n'est écrit. Il ne change que les fichiers qu'il nomme : un fichier à la place d'un
  dossier, qui l'effacerait, est refusé.
- Un push refusé (le dépôt distant a bougé) remet la branche où elle était : 409, à refaire
  après un `fetch`. L'espace ne garde jamais un commit que le dépôt distant n'a pas.
- Les dépôts distants sont en `https`, sans identifiants dans l'adresse : le jeton passe à
  chaque requête, et seule la commande git qui en a besoin le voit (`GIT_ASKPASS`).
- Un projet fait une action à la fois ; deux projets ne s'attendent pas.
- Un refus 409 porte un `code` (`branch_moved`, `remote_moved`, `remote_not_empty`…), un 404
  d'espace absent `no_workspace`, un 502 la `reason` du dépôt distant : l'API en tire le message
  de la page. Un dépôt relié garde sa branche par défaut. Une requête porte 64 Mo au plus.

## Sécurité

- Les chemins et les noms de branches sont vérifiés avant git : pas de `..`, de chemin absolu,
  de `.git`, de caractère de contrôle, rien que git lirait comme une option.
- Les commandes partent sans shell, avec un environnement minimal (rien de celui de l'exécuteur,
  son secret surtout), sans hook, sans la configuration git de la machine, avec une limite de
  durée (`COMMAND_TIMEOUT_MS`) et de sortie.
- Dans son image, l'exécuteur tourne en root, avec les seules capacités que lui donne la pile :
  il crée un utilisateur système par projet (`p_` et 24 chiffres hexadécimaux de son id), qui
  possède son dossier, fermé aux autres, et lance les commandes du projet sous cet utilisateur
  (`ISOLATE`, `auto` par défaut : en root sous Linux seulement).
- La pile de production le met sur un réseau à lui et à l'API, sans Postgres ni Caddy, et ne
  publie pas son port.

## Développement

- `pnpm turbo run dev --filter=@repo/executor` : `pnpm bootstrap` écrit d'abord son `.env`, avec
  le même `EXECUTOR_SECRET` que celui de `apps/api`.
- Port 3200 par défaut (`PORT`), sur `127.0.0.1` (`HOST`).
- Les tests lancent le vrai git, sur des dossiers temporaires, avec des dépôts distants locaux
  (`ALLOW_FILE_REMOTES`, réservé aux tests).
- Les `@repo/*` sont bundlés : leurs dépendances externes doivent aussi être déclarées ici
  (voir `docs/decisions/0004-dependances-des-apps-bundlees.md`).
- Image : `docker build -f apps/executor/Dockerfile .` depuis la racine.
