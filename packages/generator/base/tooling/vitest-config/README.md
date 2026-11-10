# @repo/vitest-config

`defineNodeConfig(dir)` : config Vitest des packages et apps testés contre de vrais services. Elle
expose aux tests les fichiers `.env` du dossier et l'environnement du processus, chaque
`DATABASE_URL*` pointé sur la base des tests (`app` → `app_test`) : les tests n'écrivent jamais
dans les données de dev. `testDatabaseUrl` (`@repo/vitest-config/database`) fait ce changement,
pour `db:migrate:test` aussi. Les décorateurs Nest fonctionnent sans plugin.
