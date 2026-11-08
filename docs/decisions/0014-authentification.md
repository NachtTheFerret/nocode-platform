# 0014 — Authentification

- Date : 6 novembre 2026
- Statut : acceptée

## Contexte

Les projets ont besoin de comptes, de connexions et de rôles. On veut :

- des méthodes de connexion au choix, chacune désactivable : e-mail, nom d'utilisateur,
  Discord, Google, GitHub, Proton si possible, passkey ;
- des rôles admin et utilisateur, et d'autres faciles à ajouter ;
- une API protégée par défaut : une route oubliée doit refuser l'accès, pas l'ouvrir.

## Décision

### Better Auth dans l'API

- **Better Auth 1.7** (MIT), avec son adaptateur Drizzle (compatible Drizzle 1.0 RC) et ses
  plugins : nom d'utilisateur, passkey, OAuth générique, admin. Il couvre toutes les méthodes
  demandées sans service à part.
- **Sessions en base**, dans un cookie `httpOnly`, `SameSite=Lax`, `Secure` en HTTPS. Le front
  et l'API ont la même origine derrière Caddy (`/api`) : pas de CORS, pas de jeton côté
  JavaScript. Une session se révoque (déconnexion, bannissement, changement de mot de passe).
- **Monté dans Express avant Nest**, car Better Auth lit lui-même le corps des requêtes, sous
  `/api/auth` : Caddy et le proxy Vite relaient ce chemin sans retirer `/api`, parce que
  Better Auth le nomme dans ses liens et ses retours OAuth. L'intégration Nest est la nôtre,
  en quelques fichiers : un guard global, `@Public()`, `@CurrentUser()` et
  `@RequirePermissions()`.
- **Secret** `BETTER_AUTH_SECRET`, généré par `pnpm bootstrap`. Mots de passe hachés par scrypt
  (le défaut de Better Auth), limite de débit de Better Auth sur ses routes, en mémoire (une
  instance d'API), avec l'adresse du client lue dans `X-Forwarded-For`, que Caddy remplace
  (derrière une plateforme, par celle que donne son proxy).

### Les méthodes

`AUTH_METHODS` liste les méthodes actives, par exemple `email,username,passkey,discord`. Le
front lit cette liste (`GET /sign-in-methods`) et n'affiche que celles-là.

| Méthode       | Ce qu'elle fait                                                                    | Configuration                        |
| ------------- | ---------------------------------------------------------------------------------- | ------------------------------------ |
| `email`       | inscription et connexion par e-mail et mot de passe                                | aucune                               |
| `username`    | connexion par nom d'utilisateur, en plus de l'e-mail que Better Auth exige         | demande `email`                      |
| `passkey`     | une passkey (WebAuthn) ajoutée depuis son compte, puis connexion sans mot de passe | demande `email` ou un fournisseur    |
| `discord`     | fournisseur intégré à Better Auth                                                  | `DISCORD_CLIENT_ID` et `_SECRET`     |
| `google`      | fournisseur intégré                                                                | `GOOGLE_CLIENT_ID` et `_SECRET`      |
| `github`      | fournisseur intégré                                                                | `GITHUB_CLIENT_ID` et `_SECRET`      |
| `simplelogin` | OpenID Connect par le plugin OAuth générique : les comptes Proton y entrent        | `SIMPLELOGIN_CLIENT_ID` et `_SECRET` |

Proton n'ouvre pas sa connexion aux sites tiers. SimpleLogin, le service d'alias de Proton,
est un fournisseur OpenID Connect, et un compte Proton s'y connecte : c'est le chemin possible,
affiché « SimpleLogin (Proton) ».

Une méthode listée sans sa configuration arrête l'API au démarrage, comme toute variable
manquante.

Avec la fonctionnalité `email` (ADR 0013), l'adresse est vérifiée
avant la première connexion, une connexion avant la confirmation renvoie un lien, et « mot
de passe oublié » en envoie un. Le lien de confirmation ne connecte personne et mène à la page
de connexion : envoyé par un autre, il connecterait son lecteur au compte de cet autre. Une
inscription sur une adresse déjà prise envoie à son propriétaire le lien pour choisir le mot
de passe, qui confirme aussi l'adresse : quelqu'un qui l'aurait inscrite avant lui perd son
mot de passe et ses sessions. Une passkey ou un compte de fournisseur qu'il y aurait ajoutés
restent, visibles sur la page du compte, d'où le propriétaire les retire. Sans `email`, l'adresse n'est pas vérifiée, et un mot de passe
oublié se redéfinit par un admin, avec la route `/api/auth/admin/set-user-password` de Better
Auth, qui ferme aussi les sessions du compte : la page admin du front ne l'offre pas. L'adresse
d'un compte n'y prouve donc rien : elle ne doit donner aucun droit.

Avec `email`, les e-mails vont au plus trois fois par heure à une adresse pour une même raison : une boucle
de connexions ou de demandes, d'où qu'elle vienne, n'inonde pas une boîte. Un fournisseur qui
n'a pas vérifié l'adresse (Discord le dit) ne crée pas de compte : son lien resterait au compte
une fois l'adresse reprise par son propriétaire. L'API refuse un corps de plus de 64 Ko vers
`/api/auth`, ou sans longueur annoncée, que Better Auth lirait en entier : avant lui, quel que
soit le chemin du proxy qui y mène.

Un compte Discord, Google… se rattache tout seul au compte de même adresse seulement si les
deux adresses sont vérifiées. Sans cette règle, quelqu'un pourrait créer un compte à l'adresse
d'un autre et partager l'accès de celui qui s'y connecterait ensuite par Google. Sinon, on le
rattache depuis la page de son compte, une fois connecté ; rattaché ainsi, il peut avoir une
autre adresse.

### Les rôles

- Le plugin admin de Better Auth, avec le contrôle d'accès dans un package `@repo/auth`,
  utilisable dans le navigateur : des ressources et leurs actions, puis des rôles qui en
  accordent une partie. `user` et `admin` au départ ; un rôle de plus est une entrée.
- L'API vérifie une permission par `@RequirePermissions({ user: ["list"] })` ; le front cache
  ce que le rôle ne permet pas, avec les mêmes définitions (`can`).
- Une page admin liste les comptes, change leur rôle et les bannit. Le premier admin est nommé
  par une requête SQL, documentée dans le README de l'API.

### La protection par défaut

Un guard global demande une session sur toute route de l'API, sauf celles marquées
`@Public()` : la santé, la documentation, le téléchargement d'un fichier (son id ne se devine
pas). Sans session, 401 ; sans la permission, 403. Une permission demande une session même
dans un contrôleur `@Public()`. Avec `files`, téléverser demande donc une session.

`@Public({ viewer: true })` ouvre une route à tous, mais lit la session d'un visiteur connecté :
`@Viewer()` donne son id, ou rien. Une page publique peut ainsi montrer à un membre ce qui le
concerne (ses « j'aime » dans une liste de messages) sans demander de connexion aux autres.

Le guard ne renouvelle pas la session : seules les routes de Better Auth le font, car elles
renvoient le cookie qui va avec.

### Les données

Les tables de Better Auth (`users`, `sessions`, `accounts`, `verifications`, `passkeys`) vivent
dans un schéma Postgres `auth`. Le rôle en lecture seule n'y a pas accès : le bot, ou tout
autre lecteur, ne lit ni les hachés de mots de passe, ni les sessions, ni les jetons OAuth.

### Le front

Des pages de connexion, d'inscription, de mot de passe oublié (avec `email`), de compte
(profil, mot de passe, passkeys, comptes rattachés) et d'admin, et un menu (compte, admin,
déconnexion). Le client `better-auth/react` donne la session ; les routes privées redirigent
vers la connexion avant de se charger, et une session impossible à vérifier s'affiche comme
une erreur, pas comme un visiteur.

## Options écartées

- **Un service d'identité** (Keycloak, Zitadel, Authentik) : un serveur de plus à faire tourner
  et à mettre à jour, pour des projets qui n'ont qu'une application.
- **Un SaaS** (Clerk, Auth0, WorkOS) : payant au-delà d'un seuil, et les comptes vivent hors
  de notre base.
- **Passport ou une auth écrite à la main** : chaque méthode, la vérification, la
  réinitialisation et les passkeys seraient à écrire et à sécuriser nous-mêmes.
- **Des jetons JWT sans état** : pas de révocation avant l'expiration.
- **Le module communautaire `@thallesp/nestjs-better-auth`** : il désactive l'analyse du corps
  des requêtes de toute l'application et la refait lui-même ; notre intégration tient en
  quelques fichiers.
- **Une fonctionnalité par méthode** : sept fonctionnalités et leurs combinaisons à tester
  pour quelques lignes chacune ; une variable suffit à les désactiver.

## Conséquences

- Chaque fournisseur demande une application déclarée chez lui (portail Discord, console
  Google, GitHub, SimpleLogin), avec l'URL de retour
  `https://<domaine>/api/auth/callback/<méthode>`.
- Les passkeys demandent HTTPS (sauf `localhost`) et sont liées au domaine du site.
- La limite de débit en mémoire ne vaut que pour une instance de l'API : à passer en base ou
  dans Valkey avec plusieurs instances.
- Better Auth évolue vite : ses mises à jour passent par Renovate et la CI, comme le reste.
- Le bot ne connaît pas encore les comptes : rattacher un utilisateur Discord à son compte
  viendra avec un besoin.
