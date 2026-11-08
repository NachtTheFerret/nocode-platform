# @repo/auth

Ce que l'API et le front partagent sur l'authentification, utilisable dans le navigateur
([ADR 0014](../../docs/decisions/0014-authentification.md)) :

- `SIGN_IN_METHODS` et `OAUTH_METHODS` : les méthodes de connexion, parmi lesquelles
  `AUTH_METHODS` de l'API choisit. `signInMethodsSchema` décrit la réponse de
  `GET /sign-in-methods`.
- `ac` et `roles` : les ressources et leurs actions, puis les rôles qui en accordent une partie
  (`user`, `admin`). Un rôle de plus est une entrée de `roles` ; une ressource du projet
  s'ajoute à `statement`.
- `Permissions` : ce que prennent `@RequirePermissions()` dans l'API et `can` dans le front.
