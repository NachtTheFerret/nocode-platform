# @repo/api

API NestJS 12 sur Express, construite par le CLI Nest avec Rspack. C'est la seule app qui
écrit en base (rôle `app_rw`). Au départ, elle ne sert que sa santé : les routes du projet
s'ajoutent en modules, validées et sérialisées avec les schémas zod de `@repo/schemas`
(Standard Schema).

- `/health` (terminus) et `/docs` (Swagger).
- Au démarrage : applique les migrations en attente
  ([ADR 0005](../../docs/decisions/0005-migrations.md)).
- Sécurité : en-têtes de sécurité et protection CSRF de Nest 12.1.

<!-- feature:files -->

## Fichiers

`POST /files` (multipart, champ `file`) : le flux part vers `@repo/storage`, qui vérifie le
contenu ; 415 pour un type refusé, 413 au-delà de la limite, 400 pour une image illisible.
`GET /files/:fileId/content` : le fichier, en flux depuis le stockage. Au démarrage, l'API crée
le bucket s'il manque ; `/health` vérifie le stockage
([ADR 0011](../../docs/decisions/0011-fichiers-et-images.md)).

<!-- end feature:files -->

<!-- feature:auth -->

## Comptes

Better Auth répond sous `/api/auth`, monté dans Express avant Nest
([ADR 0014](../../docs/decisions/0014-authentification.md)). `GET /sign-in-methods` donne les
méthodes de `AUTH_METHODS`, que la page de connexion affiche.

Un guard global demande une session sur toutes les routes : 401 sans session.

- `@Public()` ouvre une route ou un contrôleur à tous.
- `@RequirePermissions({ user: ["list"] })` demande une permission des rôles de `@repo/auth` :
  403 sans elle, et une session même dans un contrôleur `@Public()`.
- `@CurrentUser()` donne l'utilisateur connecté.

Dans les tests, `apiClient(app)` est connecté avec un nouveau compte.

Le premier admin se nomme en SQL, une fois son compte créé. En dev, dans la base nommée par
`APP_DB` de `docker/.env` :

```bash
docker compose -f docker/compose.yaml exec postgres psql -U app_rw -d <APP_DB> -c "update auth.users set role = 'admin' where email = lower('moi@example.com')"
```

En production, dans la base `APP_DB` de `.env.prod` (`app` par défaut) :

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec postgres psql -U app_rw -d app -c "update auth.users set role = 'admin' where email = lower('moi@example.com')"
```

Ensuite, la page admin du front change les rôles. Un rôle de plus est une entrée de `roles`
dans `@repo/auth`.

<!-- end feature:auth -->

<!-- feature:email -->

## E-mails

`EmailModule` fournit le `Mailer` de `@repo/email` sous le jeton `MAILER`. En dev, Mailpit reçoit
tout (http://localhost:8025).

<!-- end feature:email -->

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
