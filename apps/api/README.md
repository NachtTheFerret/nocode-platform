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

Une route de plus : un module dans `AppModule`, ses schémas zod dans `@repo/schemas` (avec un
`.meta({ id })`, le nom du composant OpenAPI), et des noms de méthodes uniques entre les
contrôleurs, qui nomment les hooks du front. Puis `pnpm turbo run generate` régénère le client
du front. Dans les tests, `apiClient(app)` de `src/testing.ts` appelle l'API, connecté quand
elle demande une session.

Commandes : `pnpm turbo run dev --filter=@repo/api`, avec le `.env` qu'écrit `pnpm bootstrap`,
et `pnpm turbo run openapi --filter=@repo/api`, qui écrit `openapi.json` pour le client du
front.
