# @repo/api

API NestJS 12 sur Express, construite par le CLI Nest avec Rspack. C'est la seule app qui
écrit en base (rôle `app_rw`). Au départ, elle ne sert que sa santé : les routes du projet
s'ajoutent en modules, validées et sérialisées avec les schémas zod de `@repo/schemas`
(Standard Schema).

- `/health` (terminus) et `/docs` (Swagger).
- Au démarrage : applique les migrations en attente
  ([ADR 0005](../../docs/decisions/0005-migrations.md)).
- Sécurité : en-têtes de sécurité et protection CSRF de Nest 12.1.

<!-- feature:queue -->

## Bus

`ValkeyModule` ouvre la connexion à Valkey, que `/health` vérifie. Les workers des jobs
(`defineJob` de `@repo/queue`) s'appuient dessus.

<!-- end feature:queue -->

## Projets et environnements

`ProjectsModule` (`src/projects`) garde les projets de l'outil et leurs environnements (tables
`projects` et `environments`), et relaie à l'interface ce que l'API d'administration de chaque
environnement dit de ses runs (`/admin/v1` du projet généré).

- La clé `ADMIN_API_KEY` d'un environnement est scellée en AES-256-GCM avec
  `ENVIRONMENT_KEYS_SECRET`, qu'écrit `pnpm bootstrap` : une copie de la base ne donne aucune
  clé. L'API ne la rend jamais, et ne l'ouvre que pour appeler l'environnement.
- Un appel à un environnement attend 5 s au plus et ne suit pas les redirections, qui pourraient
  porter la clé ailleurs : il dit où elle mène, pour qu'on donne cette adresse. Sa réponse est lue avec le contrat de `@repo/schemas` (`admin.ts`).
- Ce qui échoue chez lui répond 502, avec son problème : `unreachable`, `refused`, `closed`,
  `incompatible`, `failed`, ou `outdated` quand le projet sert une révision trop ancienne pour
  ce qui est demandé. Une 400 du projet sur la liste des runs (un filtre qu'il refuse) repart en
  400, avec son message ; ailleurs, c'est l'outil qui a fait la requête, et c'est un `failed`.
  `GET …/state` ne répond jamais 502 : il donne l'état de l'environnement, pour l'accueil.
- L'outil lit d'abord la révision de l'environnement (`meta`, gardée 60 s), et ne lui demande que
  ce qu'elle sait : un projet de révision 0, qui n'a pas de `meta`, répond 404 comme une API
  fermée, et ses workflows les départagent. À partir de la révision 1, l'état ne compte que les
  runs pas finis (`counts=active`) et ce qui s'est passé en 24 h, au lieu de toute la table.
- Pas de comptes tant que l'outil ne tourne que sur la machine de son propriétaire. Une fois
  hébergé, il faudra aussi refuser les adresses d'environnement internes à son serveur.

Une route de plus : un module dans `AppModule`, ses schémas zod dans `@repo/schemas` (avec un
`.meta({ id })`, le nom du composant OpenAPI), et des noms de méthodes uniques entre les
contrôleurs, qui nomment les hooks du front. Puis `pnpm turbo run generate` régénère le client
du front. Dans les tests, `apiClient(app)` de `src/testing.ts` appelle l'API, connecté quand
elle demande une session.

Commandes : `pnpm turbo run dev --filter=@repo/api`, avec le `.env` qu'écrit `pnpm bootstrap`,
et `pnpm turbo run openapi --filter=@repo/api`, qui écrit `openapi.json` pour le client du
front.
