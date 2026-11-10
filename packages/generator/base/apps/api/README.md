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
  `Authorization: Bearer <clé>` ; `pnpm bootstrap` en écrit une par API, et sans clé elle est
  fermée (404). L'outil no-code s'en sert pour suivre les runs, et n'importe quel client aussi :
  elle est décrite dans `/docs`, sous « admin ».

  | Route                               | Réponse                                                                                                                                     |
  | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
  | `GET /admin/v1/workflows`           | Les workflows, leurs versions, leurs runs par statut                                                                                        |
  | `GET /admin/v1/runs`                | Les runs, les plus récents d'abord : `workflow`, `status`, `limit` (50 au plus 100), `after` (l'id du dernier run de la page précédente)    |
  | `GET /admin/v1/runs/:id`            | Un run, son entrée, sa sortie, son erreur, et ses étapes dans l'ordre où elles ont démarré                                                  |
  | `GET /admin/v1/runs/:id/steps/:key` | Une étape : ce sur quoi elle a travaillé, ce qu'elle a rendu, son erreur ; la clé est son chemin (`notify.3.send_mail`), encodée dans l'URL |

  Les valeurs sortent en JSON simple : une date en ISO, un `bigint` en chiffres.

- Au démarrage, l'API applique les migrations en attente, une API à la fois, puis démarre le moteur
  de workflows, qui ne prend que les runs de ses workflows.

Commandes : `pnpm turbo run dev --filter={{APP_NAME}}`, et
`pnpm turbo run openapi --filter={{APP_NAME}}`, qui écrit `openapi.json`.
