# {{APP_NAME}}

Une API du projet, en NestJS sur Express, construite par le CLI Nest avec Rspack. Les API du projet
partagent la base (rôle `app_rw`) ; chacune sert ses modules et exécute leurs workflows.

- Chaque module que sert l'API a son dossier dans `src/`, un sous-module dans celui de son parent :
  son module Nest et son contrôleur, ses événements dans `events/`, ses workflows dans
  `workflows/` et ses blocs, écrits à la main, dans `blocks/`. Ce qui n'a pas de module est à la
  racine de `src/`. Ce que plusieurs API utilisent d'un module (événements, blocs) est dans son
  package : `packages/<module>`, `packages/orders-shipping` pour le sous-module
  `orders/shipping`, `packages/shared` pour ce qui n'a pas de module.
- `/health` vérifie Postgres et Valkey ; `/docs` affiche la documentation OpenAPI.
- `/admin/v1` est l'API d'administration : elle lit les workflows et les runs de tout le projet,
  puisque ses API partagent la base. Elle demande la clé `ADMIN_API_KEY` du `.env`, en
  `Authorization: Bearer <clé>` ; `pnpm bootstrap` écrit la même dans le `.env` de chaque API, et
  sans clé elle est fermée (404). L'outil no-code s'en sert pour suivre les runs, et n'importe quel
  client aussi : elle est décrite dans `/docs`, sous « admin ».
- En développement, la console de l'outil lit ce projet depuis le navigateur (« Sur votre
  machine ») : `/admin/v1` et `/docs-json` répondent à une page de tout site,
  sans cookie, et la clé reste exigée ; `meta` dit la branche sortie (`branch`). En production
  (`NODE_ENV=production`), rien de cela : aucune page d'un autre site, et `branch` vaut `null`.

  | Route                               | Réponse                                                                                                                                                                                                                                                                                            |
  | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `GET /admin/v1/meta`                | La révision de la v1 que sert le projet, ce qu'elle ajoute (`features`), ses limites, l'heure de Postgres, et quelle application répond (`app.id`)                                                                                                                                                 |
  | `GET /admin/v1/app`                 | L'application : son `id`, son port et les modules qu'elle sert d'après la définition ; ses workflows, ceux qui tournent dans la requête compris, avec leurs versions gardées, leur déclencheur (méthode et chemin, ou événement), ce qu'ils émettent et attendent ; ses événements et leur libellé |
  | `GET /admin/v1/workflows`           | Les workflows, leurs versions, leurs runs par statut (`counts=active` : les runs pas finis seulement), les runs lancés et ceux qui ont échoué en 24 h, et le dernier échec                                                                                                                         |
  | `GET /admin/v1/runs`                | Les runs, les plus récents d'abord : `workflow`, `status`, `limit` (50 au plus 100), `after` (l'id du dernier run de la page précédente)                                                                                                                                                           |
  | `GET /admin/v1/runs/:id`            | Un run, son entrée, sa sortie, son erreur, sa clé d'idempotence, l'émission qui l'a lancé, son worker, et ses étapes (rôle, erreur)                                                                                                                                                                |
  | `GET /admin/v1/runs/:id/steps/:key` | Une étape : ce sur quoi elle a travaillé, ce qu'elle a rendu, son erreur ; la clé est son chemin (`notify.3.send_mail`), encodée dans l'URL                                                                                                                                                        |
  | `GET /admin/v1/engine`              | Le moteur : les émissions à distribuer, les réveils en retard (et de quels workflows), les baux, les workers qui tiennent un run, les attentes ouvertes                                                                                                                                            |

  Les valeurs sortent en JSON simple : une date en ISO, un `bigint` en chiffres. Une révision
  n'ajoute que des champs et des routes : un client lit `meta` avant de demander ce qu'un projet
  plus ancien ignorerait (il n'a pas de `meta` en révision 0). La révision 2 dit quelle
  application répond, et la décrit (`/app`) : toutes les API lisent les mêmes runs, et c'est ainsi
  qu'un client sait à quelle application revient chaque workflow, et voit une adresse qui mène à
  une autre application que celle qu'il croyait. `/app` ne lit aucune table : il dit ce que dit le
  code, `src/identity.ts` (écrit par le générateur) et les décorateurs `@Workflow` (`route`,
  `emits`, `waits`) ; une émission faite dans un bloc custom n'y figure pas. Le rôle d'une étape dit ce que dit
  sa clé : une compensation (`undo:`), une émission (`emit:`), une étape, un sommeil, une attente.
  Les lectures passent par un pool à part, de trois connexions, en lecture seule, qui arrête une
  requête au bout de 4 s, quelles que soient les options de `DATABASE_URL` : un tableau de bord ne
  prend jamais les connexions du moteur. La clé est faite de 32 à 512 caractères ASCII visibles,
  sans espace.

- Au démarrage, l'API applique les migrations en attente, une API à la fois, puis démarre le moteur
  de workflows, qui ne prend que les runs de ses workflows.

Commandes : `pnpm turbo run dev --filter={{APP_NAME}}`, et
`pnpm turbo run openapi --filter={{APP_NAME}}`, qui écrit `openapi.json`.
