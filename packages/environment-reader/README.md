# @repo/environment-reader

Package Just-in-Time : son `exports` pointe vers `src/index.ts`, aucune étape de build.
Utilisable dans le navigateur comme dans Node (lib `dom`, pas de types `node`).

Ce que l'outil lit de l'API d'administration d'un environnement (ADR 0017) : `AdminReader` (ses
appels, ses caches, ses limites de taille, les problèmes d'un environnement), `EnvironmentReader`
(l'API qui lit les runs d'un environnement, sa santé, ce que décrit chaque API), `routesOf` (les
routes que décrit l'OpenAPI d'une API). Une OpenAPI dont un schéma est référencé de nombreuses fois
grossit à chaque niveau : `routesOf` résout au plus 200 000 nœuds pour tout le document, et ce qui
dépasse devient un schéma vide (`{}`), la route gardant ses paramètres et ses réponses. Le réseau
est à l'appelant : un transport qui fait la requête que dit `requestOf` et traduit une connexion
qui échoue par `connectionError`. L'API le fournit avec undici et ses agents
(`apps/api/src/projects/admin-client.ts`), qui refusent certaines adresses.
La console le fournit avec le `fetch` du navigateur pour Local, qu'elle lit sur la machine du
développeur avec la clé qu'elle garde (`apps/web/src/lib/local/relay.ts`, ADR 0020).

Pour l'utiliser ailleurs : `"@repo/environment-reader": "workspace:*"` dans les dépendances. Une
app bundlée par Rspack doit aussi déclarer les dépendances externes de ce package, ici `zod`
(voir `docs/decisions/0004-dependances-des-apps-bundlees.md`).
