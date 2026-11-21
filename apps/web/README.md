# @repo/web

SPA React 19 : Vite 8, routes en fichiers TanStack Router, TanStack Query et Form, Tailwind v4,
shadcn/ui sur Base UI. C'est la console de l'outil no-code, en français, sombre par défaut :

- une barre latérale avec les projets, leurs environnements (joignable ou non, échecs des
  dernières 24 h, leurs runs), une palette (`Ctrl K`) et les raccourcis (`?`, une seule carte dans
  `src/lib/keymap.ts`) ; sous 1024 px, la même dans un tiroir qu'ouvre le bouton de l'en-tête (ou
  `Ctrl B`), et sous 768 px une palette en plein écran ;
- l'accueil (les projets), la page d'un projet (ses environnements), la vue d'ensemble d'un
  environnement (ses comptes, son moteur, ses workflows, ses derniers échecs), la liste de ses runs
  (un tableau TanStack Table dont chacun range les colonnes, des filtres en puces, le direct, un
  panneau qui suit `j` et `k`), et la page d'un run (sa chronologie, qui compresse les longues
  attentes, ses valeurs dans CodeMirror, sa pile d'appels) ;
- les réglages, gardés dans le navigateur (`src/lib/preferences.ts`) : thème, densité, taille du
  texte, dates relatives ou absolues, fuseau, direct, raccourcis, colonnes.

Les mots des statuts, des problèmes et le diagnostic d'un run sont dans `src/lib/runs.ts`. Rien
n'est trié ni compté sur une page de 50 runs comme si c'était le total : l'ordre et les comptes
sont ceux du projet. CodeMirror n'est chargé qu'à l'ouverture d'un run.

- Client de l'API généré par orval dans `src/api/generated` (tâche `generate`, depuis
  `apps/api/openapi.json`) : hooks TanStack Query et handlers MSW
  ([ADR 0010](../../docs/decisions/0010-client-api.md)).
- `/api` est relayé vers l'API : par le proxy Vite en dev (et `vite preview`), par Caddy dans
  l'image.
- Une réponse autre que 2xx lève une erreur : chaque page distingue chargement (`Loading`),
  erreur (avec « Réessayer », `LoadError` de `src/components/load-state.tsx`) et absence de
  données. Une API injoignable ne doit jamais passer pour une liste vide. Une page qui échoue
  sans le gérer affiche `RouteError`.
- Formulaires : un `<form noValidate>` dont React tient les champs. À l'envoi, le schéma zod de
  `@repo/schemas` (`safeParse`) les vérifie avant toute requête, et chaque champ refusé dit
  pourquoi (`FieldError` de `src/components/ui/field.tsx`, avec `aria-invalid`). Un champ dit ce
  qu'il attend (`FieldDescription`) avant le premier refus. Le refus du serveur s'affiche avec
  `FormError`, dans les mots d'`errorMessage` (`src/components/form.tsx`) : le message de l'API
  (une erreur avec un `status`, comme en lève le client généré), ou qu'il est injoignable ; une
  page traduit les refus qu'elle connaît (`repositoryRefusal` pour le dépôt). Un envoi réussi
  s'annonce dans un `role="status"` (« Enregistré. »). Aucune page ne se sert aujourd'hui de
  `useAppForm` (TanStack Form et les champs de shadcn/ui, `src/components/app-form.tsx`) : il
  reste pour un formulaire qui en aurait besoin, à part pour que la bibliothèque ne se charge
  qu'avec lui.
- Pages : chacune nomme son onglet (`head` de sa route) et rend son `<h1 tabIndex={-1}>` avant
  ses états de chargement : après une navigation, le titre prend le focus, qu'un lecteur d'écran
  lit. Une adresse inconnue donne « Page introuvable ». Un bouton désactivé pendant son appel
  garde le focus (`aria-disabled`).
- Tests : Vitest Browser Mode (Chromium) avec les handlers MSW générés. `mockApi` de
  `src/testing.tsx` remplace l'API pour les tests d'un fichier, `renderApp` monte toute
  l'application avec un routeur en mémoire.
- `optimizeDeps.entries` couvre tout `src/` : sans cela, Vite découvre tard les dépendances
  des routes chargées à la demande et recharge la page, test en cours compris. Après l'ajout d'une
  dépendance, le cache des tests (`node_modules/.vite/vitest`) peut dater : le vider.
- Les handlers MSW générés, de la forme `*/projects/:projectId/…/runs/:runId`, attrapaient aussi
  les modules de Vite (`/src/routes/projects/$projectId/…/runs/index.tsx`) : la page d'un test se
  rechargeait. `mockApi` laisse passer les modules avant tout handler. Un fichier de route
  n'exporte que `Route`, pour le découpage du code.
- Composants : `pnpm exec shadcn add <composant>` dans ce dossier (la version du catalog, qui
  respecte l'âge minimum des paquets).
- `src/routeTree.gen.ts`, la liste des routes, est généré (`tsr generate` dans `generate`,
  puis le plugin Vite en dev) et non versionné : il suit les pages que les fonctionnalités
  ajoutent ou retirent.
