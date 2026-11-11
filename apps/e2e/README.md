# @repo/e2e

Tests de bout en bout Playwright de la console. Ils démarrent trois serveurs à eux, sur des ports
à eux, à côté de ceux de dev qui peuvent continuer de tourner :

| Serveur                          | Port (variable)         | Rôle                                                                                                                            |
| -------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `fixtures/fake-admin-api.ts`     | 3901 (`E2E_ADMIN_PORT`) | une fausse API d'administration, aux données fixes                                                                              |
| l'API compilée (`apps/api/dist`) | 3100 (`E2E_API_PORT`)   | la plateforme, sur la base des tests (`_test`), toutes adresses permises (`ENVIRONMENT_ADDRESSES=any`, quel que soit le `.env`) |
| `vite preview` du front compilé  | 4173 (`E2E_WEB_PORT`)   | la console, dont le proxy envoie `/api` à l'API (`API_PROXY_TARGET`)                                                            |

Chacun sur 127.0.0.1 (`fixtures/servers.ts`) : par le nom `localhost`, que `vite preview` liait à
::1 ici, Firefox essayait d'abord 127.0.0.1 et attendait 2 s à chaque test. Le proxy de la console
garde ses connexions ouvertes (`apps/web/vite.config.ts`) : fermées après chaque requête à `/api`,
elles laissaient plus de sockets en attente (`TIME_WAIT`, 2 min) que Windows n'a de ports
(16 384), et une suite lancée juste après une autre ne se connectait plus
(`ERR_ADDRESS_IN_USE`, `ERR_NO_BUFFER_SPACE`).

`pnpm turbo run e2e` construit l'API et le front, puis lance les tests. Il faut que
l'infrastructure tourne (`pnpm infra:up`), que les navigateurs de Playwright soient installés
(`pnpm --filter @repo/e2e exec playwright install chromium webkit firefox`) et que `apps/api/.env`
existe (`pnpm bootstrap`). Les autres ports peuvent rester pris : 3000, 3002, 5173.

À lancer **après** les tests de l'API, jamais en même temps : les deux écrivent dans la même base
`_test`, que les tests de l'API vident avant chacun de leurs tests. Lancés ensemble (par exemple
`pnpm turbo run test e2e`), les projets de l'e2e disparaissent en cours de route.

## Les données

- `fixtures/data.ts` : 92 runs d'une boutique et de son entrepôt, de tous les statuts, avec des
  étapes de tous les rôles (étape, sommeil, attente, émission, compensation), un run échoué avec
  sa pile, un run de 250 étapes, un run tronqué à 2 000 étapes, l'émission
  `label.emit:order.labelled#1`, des noms et un message d'erreur longs. Aucun hasard : les dates
  partent de `NOW` (le 10 novembre 2026 à 12 h UTC), les identifiants sont des uuid v7 numérotés.
  `RUN` et `STEP` nomment ceux qu'un test ouvre.
- `fixtures/fake-admin-api.ts` : la version 1 de l'API d'administration, un mode par préfixe de
  chemin :
  - `/ok` : révision 1, tous les runs ;
  - `/old` : révision 0 (pas de `meta` ni de `engine`, moins de champs) ;
  - `/closed` : pas d'`ADMIN_API_KEY`, 404 partout ;
  - `/garbage` : une page web à la place de l'API ;
  - `/live/<scope>` : la révision 1, plus les runs qu'un test ajoute
    (`POST /live/<scope>/control/runs`, 29 au plus).
    Chaque préfixe tient le journal de ce qu'on lui a demandé (`GET <préfixe>/control/requests`),
    que `POST <préfixe>/control/reset` vide avec les runs ajoutés. La clé attendue est `ADMIN_KEY`.
    `pnpm --filter @repo/e2e fake-admin-api` la lance seule.
- `global-setup.ts` : vide la base des tests de ses projets, puis crée, par l'API de la plateforme
  (qui scelle les clés), les projets décrits dans `fixtures/environments.ts` :
  - « Boutique » : Local (`/ok`), Production (`/ok` avec une clé refusée), Ancienne (`/old`),
    Fermée (`/closed`), Illisible (`/garbage`), Injoignable (`127.0.0.1:9`, un port que fetch
    refuse sans s'y connecter) ;
  - un projet aux noms longs, avec un environnement `/ok` ;
  - « Direct » : un environnement `/live/<projet>` par projet Playwright.
    Il vérifie ensuite que la plateforme lit chaque environnement dans l'état prévu, et chaque run et
    chaque étape courte de la fausse API : une donnée qui s'écarte du contrat échoue là, avec la
    réponse en cause. Les identifiants passent aux tests par `E2E_FIXTURE` ; la fin des tests
    supprime ces projets.

Ajouter un état : un run dans `fixtures/data.ts` (et dans `RUN` si un test l'ouvre), ou un mode de
la fausse API et l'environnement qui y pointe dans `fixtures/environments.ts`.

## Les tests

Six projets. Quatre en Chromium, qui prennent tous les specs : `phone` (390 × 844, mobile,
tactile), `tablet-portrait` (768 × 1024, tactile), `tablet-landscape` (1024 × 768, tactile) et
`desktop` (1440 × 900). Deux dans les autres moteurs, là où ils diffèrent :

- `ipad` : WebKit (Safari, et tous les navigateurs d'un iPad), l'« iPad Pro 11 » des appareils de
  Playwright tel quel (834 × 1194, mobile, tactile), donc la mise en page d'une tablette (le
  tiroir, les runs en tableau, le panneau par-dessus eux). Il prend `layout.spec.ts`,
  `mobile.spec.ts` et `a11y.spec.ts`.
- `desktop-firefox` : Firefox à la largeur du bureau (1440 × 900). Il prend `keyboard.spec.ts`,
  `layout.spec.ts` et `a11y.spec.ts` ; `layout.spec.ts` lui fait passer les mesures du bureau
  (`DESKTOPS`).

Les specs :

- `smoke.spec.ts` (desktop) : la page charge les projets de l'API ; le proxy garde ses
  connexions ouvertes ; le thème, la densité et la taille du texte s'appliquent avant que l'appli
  ne dessine.
- `layout.spec.ts` : chaque page, à la largeur de chaque projet et aux largeurs d'à côté (360 et
  320 px pour le téléphone, 1 280 et 1 920 px pour le bureau, en Chromium et en Firefox), sur les
  données fixes : pas plus large que l'écran, pas de mot coupé entre deux lettres hors du code, pas
  de défilement ailleurs que dans les zones déclarées, des cibles de 24 px au moins (44 px au
  toucher) ; en grand texte aussi (téléphone et bureau) ; un texte lisible à 4,5:1 (3:1 en grand)
  et des bords de champ à 3:1, dans les deux thèmes ; la palette, les raccourcis, les menus et le
  panneau des colonnes dans l'écran, téléphone couché compris, et fermés quand on fait défiler la
  page sous eux (à la molette sur le bureau, au clavier dans Firefox et sur l'iPad, par la barre de
  défilement dans un Chromium qui la dessine), mais pas à leur ouverture sur une page défilée ni
  quand leur liste ou le tableau des runs défile ; à 1 920 et 1 440 px, chaque page
  de la console commence où commence l'accueil (une même colonne, centrée à côté de la barre
  latérale), les réglages et la page introuvable en colonne étroite centrée, le fil d'Ariane
  au-dessus du titre ; à 1 440 px, les trois projets de l'accueil deux par rangée ; à 320 px, le
  texte d'attente de la palette entier sur chaque page, terminé par des points de suspension s'il
  était trop long.
- `mobile.spec.ts` : le tiroir de navigation sous 1 024 px (modal, focus gardé, fermeture et retour
  du focus, page derrière immobile, retour à la barre latérale quand l'écran s'élargit), les cartes
  de runs d'un téléphone et le retour à la même place, le panneau d'un run par-dessus la liste
  d'une tablette et à côté d'elle à partir de 1 280 px, le tableau des runs entier à côté de lui à
  partir de 1 440 px, le tableau qui défile de côté sans couvrir ses menus, le texte des cartes de
  runs au milieu de leur hauteur, à la hauteur de leur menu, le fil d'Ariane à la largeur de ses noms
  au toucher (le même écart autour de chaque chevron, une cible de 44 × 44 px autour de chaque lien),
  le menu d'un filtre sans défilement quand l'écran a la place, la raison d'un environnement en
  panne sur une ligne dans la barre latérale d'une tablette, la page d'un run sur un téléphone.
  Chaque test tourne là où sa mise en page vaut, sur l'iPad de WebKit aussi.
- `keyboard.spec.ts` (bureau, en Chromium et en Firefox) : une tâche entière au clavier, de
  l'accueil à l'erreur d'une étape ; le focus visible à chaque Tab de cinq pages et jamais sous
  l'en-tête collant ; l'en-tête qui ne ramène pas la page en haut ; le focus visible en couleurs
  forcées (« Contraste élevé »).
- `motion.spec.ts` : un menu, la palette, le panneau et le tiroir entrent par un court fondu, dans
  leur budget de durée (motion.md) ; avec le mouvement réduit, rien ne bouge ; rien ne tourne au
  repos ; la première ouverture de la palette et des raccourcis aussi rapide que les suivantes, une
  fois leur code venu ; le décalage de mise en page au chargement (CLS) sous 0,1, sur chaque projet,
  ce qui a bougé dit dans le message d'un échec, et sous 0,05 pour un run en échec chargé à froid,
  à 1 440 et 768 px, le code de l'éditeur arrivant après le run ; la pastille du direct ne pousse
  aucune ligne.
- `console.spec.ts` (bureau) : la console, la plateforme et la fausse API ensemble : les tuiles
  disent les comptes que la plateforme relaie, la puce de statut part en `status=failed` et la
  page suivante avec son curseur, une émission dont la clé porte `#` et `:` part encodée, chaque
  environnement en panne dit son problème.
- `a11y.spec.ts` : les règles d'axe-core (`@axe-core/playwright`) du WCAG 2.0, 2.1 et 2.2, niveaux
  A et AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`), sur les pages des mesures de
  mise en page (accueil, projet, projet aux noms longs, vue d'ensemble joignable, à la clé refusée
  et injoignable, runs, runs avec le panneau, run en échec, réglages, page introuvable) et les
  fenêtres ouvertes (palette, raccourcis, menu d'un filtre, panneau des colonnes dès 768 px, menu
  d'une ligne, tiroir sous 1 024 px, confirmation d'un retrait), dans les deux thèmes, sur chaque
  projet : aucune violation.
- `fixtures.ts` : `test` avec `paths` (les pages sur les données créées) et `openConsole(path,
  { preferences })`, qui fixe l'horloge de la page à `NOW`, coupe le direct sauf demande, attend
  que la page soit chargée puis que le réseau se taise 250 ms (le `networkidle` de Playwright en
  attend 500, que les tests du CLS gardent : `until: "networkidle"`) ; une requête encore en cours
  après 15 s fait échouer le test, avec son adresse. Il attend enfin que la page soit dessinée
  (polices, titre, aucun environnement en vérification, rien en chargement ni en transition) ;
  `still(page)` attend la fin des transitions. Un test qui ne vaut pas pour un projet se saute
  dans son `describe`, par `test.skip(({ projectName }) => …)` ou `test.skip(({ viewport }) =>
  …)`, avant que son contexte et sa page ne soient créés : sauté dans son corps, il les paie (près
  d'une seconde sur l'iPad).
- `layout-checks.ts` : les mesures, faites dans la page (`measureLayout`), et `expectLayout`, qui
  en attend le vide et joint le rapport `layout.json` au test. Une zone qui défile se déclare par
  `data-scroll` dans la console ; un identifiant, une clé ou une adresse qui peut se couper
  n'importe où, par `data-wrap="anywhere"`, `wrap-anywhere` ou `break-all`. Une cible agrandie par
  un pseudo-élément (`hit-area`) compte pour ce qu'un doigt en atteint : ce qu'en coupe une boîte
  qui cache ce qui déborde, la cible elle-même comprise, ne compte pas. `cutText` (texte coupé
  sans sa valeur entière dans un `title`) et `outsideCards` (contenu qui déborde d'une carte) se
  mesurent et s'attendent aussi, sur chaque page comme les autres.
- `contrast.ts` : le contraste de chaque texte et du bord de chaque champ, mesuré dans la page.
- `accessibility.ts` : `expectAccessible(page, what)`, qui lance axe sur la page telle qu'elle
  est, joint ses résultats au test (`<what>.axe.json`, avec ce qu'axe n'a pas pu trancher) et
  attend zéro violation, chacune dite avec sa règle et ses éléments. Un faux positif prouvé
  s'exclut dans `EXCLUSIONS`, pour sa règle et son sélecteur seulement, avec sa raison ; il n'y en
  a aucun. En Firefox, axe tourne en « mode hérité », dans la page : la page vierge qu'il ouvre et
  referme aussitôt pour rassembler ses résultats est celle que Firefox échoue le plus à fermer
  (ci-dessous), et le test attend alors jusqu'à son délai.

Un test qui touche l'écran tape où l'élément est (`page.touchscreen.tap`) : `tap()` et `click()` de
Playwright le font d'abord défiler jusqu'à lui, et la place statique d'un en-tête collant est le
haut de la page.

`test.only` est refusé (`forbidOnly`) : aucune CI ne le verrait. Pour un seul test :
`pnpm --filter @repo/e2e e2e -g "<titre>" --project phone`. Un échec garde sa trace et une capture
(`test-results/`), et le rapport HTML est dans `playwright-report/`.

## Hors de Chromium

`motion.spec.ts` reste en Chromium : Firefox et WebKit n'ont pas l'API des décalages de mise en
page (les tests du CLS y passeraient sans rien mesurer), Playwright ne glisse pas de doigt hors de
Chromium (le tiroir qui suit le doigt), et sous la charge de la suite, WebKit dépasse de 3 à 46 ms
le budget de 200 ms d'un fondu avec le mouvement réduit (une à trois images).

- WebKit, comme Safari, ne passe pas sur les liens avec Tab : dans le tiroir, Tab va de bouton en
  bouton, et au bout, la garde de Base UI rend le focus au premier une image plus tard.
- WebKit mobile n'a pas de molette, et Playwright n'y a qu'un appui : la page derrière le tiroir
  n'y est vérifiée qu'à sa place.
- WebKit ne connaît pas `calc-size()` : au toucher, un nom du fil d'Ariane y descend à 24 px au
  lieu de 44 quand la barre manque de place (défaut du plan de tests). Sa cible dépasse alors de
  10 px de chaque côté : sur un téléphone, un écart de plus la tient loin du bouton de la
  navigation.
- Sur l'iPad, sous la charge, un appui sur un lien du tiroir échoue parfois (défaut du plan de
  tests) : le lien du routeur ne prend pas le clic.
- WebKit dit « Viewport argument key "interactive-widget" not recognized » dans sa console : il
  ignore ce réglage d'index.html, que Chromium et Firefox pour Android lisent.
- Firefox (Playwright 1.64) échoue parfois à fermer une fenêtre que son gestionnaire de session
  n'a pas encore enregistrée (`_maybeDontRestoreTabs`), sous la charge de la suite : le test
  échoue à sa fermeture, après avoir passé.
