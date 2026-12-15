# @repo/supervisor

Le processus de l'image de l'outil (ADR 0021), sous `tini`. Node le lance tel quel
(`node src/main.ts`) : il n'a aucune dépendance.

## Ce qu'il fait

1. **Le volume** : les dossiers de `/data`, chacun à son propriétaire (`postgres`, `valkey`,
   `caddy`), et `/data/secrets.json`, lisible par root seul, fait au premier démarrage.
2. **Postgres** : `initdb` la première fois, ses règles d'accès (le superutilisateur par son
   utilisateur système seul, les autres rôles avec un mot de passe, sur `127.0.0.1`), puis le rôle
   `app_rw` et la base `nocode`, faits ou remis à jour à chaque démarrage.
3. **Valkey** : sa configuration et ses utilisateurs (pas d'utilisateur par défaut ; celui de
   l'API, `nocode`, par l'empreinte de son mot de passe), puis il attend qu'il écoute.
4. **L'exécuteur, l'API et Caddy**, chacun avec le seul environnement qu'il lui faut : Caddy et
   l'exécuteur ne voient aucun mot de passe de la base.

Un service qui s'arrête repart après 1 s, puis une attente qui double à chaque arrêt de suite,
jusqu'à 30 s ; une minute de marche la remet à 1 s. À l'arrêt du conteneur, il arrête Caddy, l'API
et l'exécuteur, puis Valkey et Postgres, chacun en 8 s au plus.

## Les secrets

`/data/secrets.json` garde les mots de passe de l'API et de l'exécuteur dans Postgres et Valkey,
que chaque démarrage remet, et les deux secrets de l'API (`ENVIRONMENT_KEYS_SECRET`,
`EXECUTOR_SECRET`). Le rôle de l'exécuteur, `nocode_executor`, ne fait que créer les rôles et les
bases de Dev, et n'atteint que la base `postgres` ; son utilisateur Valkey, `executor`, ne fait
que gérer les utilisateurs et vider les clés d'un projet supprimé. Un
secret qui manque (un fichier d'une version plus ancienne) est fait ; une valeur abîmée arrête le
démarrage, car en refaire une perdrait toutes les clés scellées.

## Développement

`pnpm --filter @repo/supervisor test` : les secrets, les configurations, la relance et l'arrêt de
vrais processus Node. Le reste se vérifie dans l'image (`docs/user/installation.md`).
