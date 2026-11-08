# @repo/web

SPA React 19 : Vite 8, routes en fichiers TanStack Router, TanStack Query et Form, Tailwind v4,
shadcn/ui sur Base UI. La page d'accueil affiche l'état de l'API.

- Client de l'API généré par orval dans `src/api/generated` (tâche `generate`, depuis
  `apps/api/openapi.json`) : hooks TanStack Query et handlers MSW
  ([ADR 0010](../../docs/decisions/0010-client-api.md)).
- `/api` est relayé vers l'API : par le proxy Vite en dev (et `vite preview`), par Caddy dans
  l'image.
- Une réponse autre que 2xx lève une erreur : chaque page distingue chargement (`Loading`),
  erreur (avec « Try again », `LoadError` de `src/components/load-state.tsx`) et absence de
  données. Une API injoignable ne doit jamais passer pour une liste vide. Une page qui échoue
  sans le gérer affiche `RouteError`.
- Formulaires : `useAppForm` de `src/components/form.tsx` (TanStack Form et les champs de
  shadcn/ui). Le formulaire affiche ce que lève son `onSubmit` : le refus du serveur (une
  erreur avec un `status`, comme en lève le client généré, dont il montre le message), ou qu'il
  est injoignable. Un champ dit ce qu'il attend (`description`) avant le premier refus. `FormDone` remplace un formulaire envoyé et
  prend le focus qu'il avait.
- Pages : chacune nomme son onglet (`head` de sa route) et rend son `<h1 tabIndex={-1}>` avant
  ses états de chargement : après une navigation, le titre prend le focus, qu'un lecteur d'écran
  lit. Une adresse inconnue donne « Page not found ». Un bouton désactivé pendant son appel
  garde le focus (`aria-disabled`).
- Tests : Vitest Browser Mode (Chromium) avec les handlers MSW générés. `mockApi` de
  `src/testing.tsx` remplace l'API pour les tests d'un fichier, `renderApp` monte toute
  l'application avec un routeur en mémoire.
- `optimizeDeps.entries` couvre tout `src/` : sans cela, Vite découvre tard les dépendances
  des routes chargées à la demande et recharge la page, test en cours compris.
- Composants : `pnpm exec shadcn add <composant>` dans ce dossier (la version du catalog, qui
  respecte l'âge minimum des paquets).
- `src/routeTree.gen.ts`, la liste des routes, est généré (`tsr generate` dans `generate`,
  puis le plugin Vite en dev) et non versionné : il suit les pages que les fonctionnalités
  ajoutent ou retirent.

<!-- feature:auth -->

Comptes : `src/auth` contient le client Better Auth (`authClient`, sous `/api/auth` du site),
`can`, qui cache ce que le rôle ne permet pas, et `useAuthAction`, pour un appel depuis un
bouton (désactivé pendant l'appel, refus affiché). La déconnexion vide le cache de TanStack
Query : les requêtes générées ne sont pas propres à un utilisateur. Les pages :

- `/sign-in` et `/sign-up` offrent les méthodes que donne `GET /sign-in-methods`.
- `/forgot-password` et `/reset-password` n'existent qu'avec `email`.
- `/account` et `/admin` sont sous `_signed-in`, qui renvoie vers la connexion sans session.

Une page privée de plus va dans `src/routes/_signed-in/`. Le proxy Vite et Caddy relaient
`/api/auth` sans retirer `/api`.

<!-- end feature:auth -->

<!-- feature:files -->

Pour téléverser un fichier : ajouter `@repo/files` aux dépendances, vérifier le fichier avec
`uploadProblem` avant l'envoi, puis l'envoyer avec le hook généré de `POST /files`
([ADR 0011](../../docs/decisions/0011-fichiers-et-images.md)).

<!-- end feature:files -->

<!-- feature:images -->

`/img` est relayé vers imgproxy de la même façon que `/api`. Pour afficher une image
téléversée : `imageUrl` et `imageSrcSet` de `@repo/files`, avec `/img` pour base, un `sizes`
adapté à la mise en page, et les dimensions de l'image pour réserver sa place.

<!-- end feature:images -->
