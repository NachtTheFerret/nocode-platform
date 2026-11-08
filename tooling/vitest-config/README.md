# @repo/vitest-config

`defineNodeConfig(dir)` : config Vitest des packages et apps testés contre de vrais services.
Elle expose aux tests les fichiers `.env` du dossier et l'environnement du processus. Les
décorateurs Nest fonctionnent sans plugin
([ADR 0008](../../docs/decisions/0008-vitest-et-decorateurs.md)).
