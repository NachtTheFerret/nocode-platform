# @repo/db

Drizzle 1.0 RC (canal `rc`, version exacte) sur node-postgres : schéma, relations, client
(`createDb`), bloc `dbEnv()` et migrations.

- Une table par fichier dans `src/tables/`, réexportées par `src/schema.ts`. Après un
  changement, `pnpm --filter @repo/db db:generate` écrit la migration dans `migrations/`.
- `db:migrate` applique les migrations à la base de dev ; l'API les applique aussi à son
  démarrage. `db:migrate:test` les applique à la base des tests, `app_test` (tâche turbo dont
  dépendent les tests qui utilisent la base).
- Deux rôles : `app_rw` (API, migrations) et `app_ro` (lecture seule, pour le bot par
  exemple), créés par l'image Postgres de `docker/`. Les tests vérifient leurs droits.
  `app_ro` lit les tables à venir du schéma `public` seulement : un autre schéma qu'il doit lire
  demande une migration écrite à la main (`db:generate --custom`) avec
  `GRANT USAGE ON SCHEMA x TO app_ro` et
  `ALTER DEFAULT PRIVILEGES FOR ROLE app_rw IN SCHEMA x GRANT SELECT ON TABLES TO app_ro`.

<!-- feature:files -->

Table `files` : les fichiers téléversés. Leur contenu est dans le stockage S3, sous l'id du
fichier.

<!-- end feature:files -->
