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
