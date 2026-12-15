# @repo/api

API NestJS 12 sur Express, construite par le CLI Nest avec Rspack. C'est la seule app qui
écrit en base (rôle `app_rw`). Au départ, elle ne sert que sa santé : les routes du projet
s'ajoutent en modules, validées et sérialisées avec les schémas zod de `@repo/schemas`
(Standard Schema).

- `/health` (terminus) et `/docs` (Swagger).
- Au démarrage : applique les migrations en attente
  ([ADR 0005](../../docs/decisions/0005-migrations.md)).
- Sécurité : en-têtes de sécurité et protection CSRF de Nest 12.1. L'API écoute sur `127.0.0.1`
  (`HOST`), et ne répond qu'aux requêtes adressées à `localhost`, à un sous-domaine de
  `localhost`, à une adresse IP ou à un nom d'`ALLOWED_HOSTS` (séparés par des virgules ; un
  point devant prend les sous-domaines) : une page d'un autre site, que le DNS fait pointer sur la
  machine (DNS rebinding), reçoit une 403. L'image Docker écoute sur toutes ses interfaces, que
  seul Caddy atteint, et la pile de production met `ALLOWED_HOSTS` à `SITE_ADDRESS`.

<!-- feature:queue -->

## Bus

`ValkeyModule` ouvre la connexion à Valkey, que `/health` vérifie. Les workers des jobs
(`defineJob` de `@repo/queue`) s'appuient dessus.

<!-- end feature:queue -->

## Projets et environnements

`ProjectsModule` (`src/projects`) garde les projets de l'outil, leurs applications et leurs
environnements (tables `projects`, `applications`, `environments`), et ce que chaque environnement
déploie de chaque application (`deployments` : une adresse, et pour une API sa clé), puis relaie à
l'interface ce que l'API d'administration d'un environnement dit de ses runs (`/admin/v1` du
projet généré, lue par sa première API). Projets et environnements ont un identifiant tiré de leur
nom, numéroté s'il est pris, fixé ensuite (ADR 0017), ou celui que donne le formulaire (`new` est
pris par les pages de la console).

- `POST /projects` crée un projet, et s'il les donne ses applications (12 au plus, chacune son
  identifiant, celui de `apps/<id>.json`, son nom et son type, `api` ou `web`) et son premier
  environnement, en une transaction. `PATCH /projects/:id` le renomme.
- `POST /projects/:id/applications` ajoute une application (409 si son identifiant ou son nom est
  pris, 400 au-delà de 12, même pour deux ajouts en même temps), dans un groupe ou aucun
  (`group`) ; `PATCH` la renomme et la range (`group` omis : il reste ; `null` : elle le quitte),
  son identifiant et son type restent ; `DELETE` la retire, et chaque environnement oublie son
  adresse et sa clé.
- `POST /projects/:id/environments` prend ce que l'environnement déploie de chaque application
  (`deployments`, chacune une fois : un formulaire qui n'en connaît pas une est en retard, 409).
  `PUT …/environments/:id` l'enregistre de même. Une API
  déployée demande sa clé, sauf à l'adresse pour laquelle la clé gardée a été scellée : changer
  l'adresse demande la clé de nouveau, une clé gardée ne part jamais vers une autre adresse. Une
  application web n'a pas de clé. Une application que l'environnement ne déploie plus est oubliée,
  avec sa clé.
- Les runs d'un environnement sont une seule liste : ses API partagent la base. Une seule les lit,
  celle de la plus haute révision qui répond, la dernière qui les a lus d'abord à égalité ; si elle
  échoue comme un environnement échoue, l'outil passe à la suivante, et reprend celle qui a
  échoué après 30 s. Jamais une API où une autre application répond (`mismatch` : sa `meta` dit
  un autre identifiant, révision 2). Les routes relayées (`meta`, `workflows`, `engine`, `runs`)
  passent toutes par elle.
- `GET …/environments/:id/health` dit comment répond chaque application (une API par sa `meta`,
  une application web par sa page) et répartit les runs lus une fois entre elles, d'après les
  workflows que décrit chacune (`GET /admin/v1/app`, révision 2) : un workflow que deux
  décrivent compte pour la première déclarée (`claimedTwice`), un que personne ne décrit compte à
  part (`unattributed`), et une application qui décrit un workflow durable que la base ne connaît
  pas lit sans doute une autre base (`notInDatabase`) : ses chiffres ne sont pas donnés. La
  réponse est partagée 5 s entre ceux qui la demandent, et relue dès que l'environnement est
  enregistré, supprimé ou redéployé en Dev (une autre clé, une autre adresse). Jamais 424.
- `GET …/environments/:id/plan` donne ce que dit chaque API d'elle-même : lu maintenant, sinon la
  dernière description gardée (`deployments.plan`, jamais un run), avec le problème de la
  lecture. La description gardée n'est réécrite que si elle change, ou au bout de 5 minutes, et
  seulement à l'adresse d'où elle a été lue.
- `GET` et `PUT /projects/:id/layout` gardent où sont les boîtes du Flux, une fois pour le projet
  (64 au plus, `app:<id>` ou `database`) ; le dernier enregistré gagne, et les boîtes
  d'applications que le projet n'a plus sont oubliées.
- `POST /connection-tests` essaie une adresse avant de l'enregistrer : l'API d'administration
  d'une API, avec la clé donnée dans le corps (jamais dans l'adresse) ou celle que l'outil garde
  pour cette application, à sa propre adresse seulement (400 sinon, rien n'est envoyé), lue sans
  le cache d'une minute ; ou la page d'une application web, sans clé. Elle répond 200 avec l'état
  (`up` ou le problème), l'application qui a répondu (`self`, révision 2) et le temps de réponse,
  jamais 424.

- L'adresse d'un environnement est en http(s), sans identifiant, `?` ni `#`, de 2 048 caractères
  au plus ; l'outil en garde l'origine et le chemin. Les adresses locales restent permises.
- Un environnement « Sur votre machine » (`readByBrowser`, Local, ADR 0020) est lu par le
  navigateur, avec la clé qu'il garde : l'API garde ses adresses, refuse une clé (400) et oublie
  celles qu'elle gardait, et ne l'appelle jamais : ses routes de lecture lui répondent 409. Un par
  projet (409), jamais déployé par l'outil (400).
- La clé `ADMIN_API_KEY` d'un environnement (32 à 512 caractères ASCII visibles) est scellée en
  AES-256-GCM avec `ENVIRONMENT_KEYS_SECRET`, qu'écrit `pnpm bootstrap` (en production :
  `openssl rand -hex 32`, gardé à part de la base ; l'API refuse de démarrer sans lui) : une
  copie de la base ne donne aucune clé. Le scellé (format `v2`) est lié au déploiement et à
  son adresse : changer l'adresse en base, ou copier la clé dans une autre ligne, la rend
  illisible (erreur 500) au lieu de l'envoyer ailleurs. Une clé scellée en `v1` est encore lue,
  et scellée de nouveau en `v2` au premier appel. L'API ne rend jamais une clé, ni dans ses
  réponses ni dans ses messages d'erreur, et ne l'ouvre que pour appeler l'environnement.
- Un appel à un environnement attend 5 s au plus, réponse comprise, et ne suit pas les
  redirections, qui pourraient porter la clé ailleurs : il dit où elle mène (origine et chemin),
  pour qu'on donne cette adresse. Il lit 16 Mo au plus de réponse, décompressée, et annule le
  reste. Sa réponse est lue avec le contrat de `@repo/schemas` (`admin.ts`). Les pages qui
  demandent la même chose au même moment partagent un seul appel, par un pool de connexions
  gardées ouvertes (undici). Il en ouvre 6 au plus par origine d'un environnement, comme un
  navigateur vers un hôte : beaucoup de pages qui le lisent à la fois attendent qu'une se libère,
  dans les 5 s de leur appel, au lieu d'ouvrir autant de connexions.
- L'outil ne se connecte qu'aux adresses que permet `ENVIRONMENT_ADDRESSES` ; une adresse
  refusée répond 424 `blocked`, avec l'adresse où elle mène et pourquoi, et la page de
  l'environnement le dit (« Adresse bloquée »). Il le vérifie au moment de la connexion, sur
  l'adresse où il se connecte, sans résoudre le nom une seconde fois : toutes les adresses d'un
  nom doivent être permises, et une adresse IP écrite dans l'adresse de l'environnement, que Node
  joint sans résolution, est vérifiée aussi.
  - `any` (par défaut) refuse ce qui n'est jamais une API d'administration : le lien local, où
    les clouds servent les métadonnées de leurs serveurs (`169.254.0.0/16`, `fe80::/10`), les
    autres adresses de métadonnées et d'agents qu'ils publient (`fd00:ec2::254` et
    `fd00:ec2::23` chez AWS, `fd20:ce::254` chez Google, `fd00:c1::a9fe:a9fe` et `192.0.0.192`
    chez Oracle, `100.100.100.200` chez Alibaba, `168.63.129.16` chez Azure), `0.0.0.0/8` et
    `::`, qui mènent au serveur lui-même, le multicast (`224.0.0.0/4`, `ff00::/8`) et les
    adresses réservées (`240.0.0.0/4`, dont `255.255.255.255`), ainsi que les formes IPv6 qui
    portent une de ces adresses IPv4 (`::ffff:a.b.c.d`, `::a.b.c.d`, `64:ff9b::/96`, 6to4).
  - `public` refuse en plus toute adresse que l'internet n'achemine pas : la boucle locale
    (`127.0.0.0/8`, `::1`), les réseaux privés (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
    `fc00::/7`), `100.64.0.0/10`, les plages de documentation et de tests, et leurs formes IPv6.
    Choisissez-le pour un outil sur un serveur dont tous les environnements sont sur internet :
    une adresse d'environnement ne mène alors ni au serveur ni à son réseau. Gardez `any` quand
    des environnements tournent sur la machine ou le réseau local. Dans l'image de l'outil :
    `-e ENVIRONMENT_ADDRESSES=public` au `docker run` (`docs/user/installation.md`).
- Ce qui échoue chez lui répond 424, avec son problème : `unreachable`, `refused`, `closed`,
  `incompatible`, `failed`, `blocked`, ou `outdated` quand le projet sert une révision trop
  ancienne pour ce qui est demandé. Une 400 du projet sur la liste des runs (un filtre qu'il
  refuse) repart en 400, avec le début de son message ; ailleurs, c'est l'outil qui a fait la
  requête, et c'est un `failed`. Un run ou une étape absents répondent 404, sauf si l'API
  d'administration est fermée (`closed`), ce que dit sa `meta`. Jamais 502 ni 504, pour
  l'environnement comme pour un dépôt distant : Cloudflare met sa page à leur place, et la
  console perdrait le problème.
  `GET …/health` ne répond jamais 424 : le problème d'une application est dans sa ligne.
- `GET …/runs` relaie les conditions de la révision 3 (plusieurs workflows et statuts, version,
  période, durée, mots de l'erreur et de l'entrée, étape, tri) et `GET …/runs/facets` leurs
  comptes ; à un projet plus ancien, ce que seule la révision 3 lit répond `outdated` (ADR 0018).
- `GET …/stats/runs|durations|steps|errors` relaie les statistiques d'une période (révision 8,
  ADR 0026) : sa requête vérifiée puis envoyée telle quelle, une 400 du projet (une période qu'il
  refuse) repartant en 400 ; à un projet plus ancien, `outdated`.
- `GET …/applications/:applicationId/metrics|logs` relaie ce qu'une API de l'environnement mesure
  d'elle-même et la fin de ses journaux (révision 9, ADR 0027), lus à cette API seule : sa requête
  vérifiée puis envoyée telle quelle ; à un projet plus ancien, `outdated`.
- `POST …/applications/:applicationId/runs/:runId/cancel|pause|resume|retry|relaunch` et
  `PUT …/applications/:applicationId/workflows/:slug/enabled` relaient les actions sur les runs et
  les workflows (révision 10, ADR 0028) à l'API qui fait tourner le workflow, une fois chacune :
  un 404 ou un 409 de l'API (un run d'une autre application, une action qui ne s'applique pas à
  son statut) repart avec ce qu'elle dit ; à un projet plus ancien, `outdated`. Staging et
  Production les reçoivent aussi : c'est la console qui demande d'y taper le nom de
  l'environnement.
- `GET|POST /projects/:id/views`, `PATCH|DELETE …/views/:viewId` : les vues enregistrées des runs
  du projet, un nom et les conditions de la page, cinquante au plus.
- `GET …/applications/:applicationId/routes` lit les routes d'une API dans l'OpenAPI qu'elle sert
  (`/docs-json`), sans sa clé.
- L'outil lit d'abord la révision de l'environnement (`meta`, gardée 60 s), et ne lui demande que
  ce qu'elle sait : un projet de révision 0, qui n'a pas de `meta`, répond 404 comme une API
  fermée, et une page vide de runs les départage. À partir de la révision 1, l'état ne compte que les
  runs pas finis (`counts=active`) et ce qui s'est passé en 24 h, au lieu de toute la table.
- Pas de comptes tant que l'outil ne tourne que sur la machine de son propriétaire : la pile de
  production ne doit pas être publiée avant eux (phase 9) sans un contrôle d'accès devant elle.
  Une fois hébergé, `ENVIRONMENT_ADDRESSES=public` refuse aussi les adresses d'environnement
  internes à son serveur (boucle locale, réseau privé).

Une route de plus : un module dans `AppModule`, ses schémas zod dans `@repo/schemas` (avec un
`.meta({ id })`, le nom du composant OpenAPI), et des noms de méthodes uniques entre les
contrôleurs, qui nomment les hooks du front. Puis `pnpm turbo run generate` régénère le client
du front. Dans les tests, `apiClient(app)` de `src/testing.ts` appelle l'API, connecté quand
elle demande une session.

## Le dépôt de chaque projet

L'exécuteur (`apps/executor`, ADR 0020) tient le dépôt git de chaque projet ; l'API l'appelle à
`EXECUTOR_URL` avec `EXECUTOR_SECRET`, que `pnpm bootstrap` écrit, le même des deux côtés. La table
`repositories` garde, par projet qui a un dépôt, l'adresse de son dépôt distant et son jeton,
scellé avec `ENVIRONMENT_KEYS_SECRET` pour ce projet et cette adresse : ouvert seulement pour la
requête qui en a besoin, jamais rendu à la page (seuls ses 4 derniers caractères le sont).

- `PUT /projects/:id/repository` donne son dépôt au projet. `start: "empty"` : l'outil écrit le
  monorepo de départ (la base du générateur et la première API du projet, formatés) et le commite
  sur `defaultBranch`, puis, si `remote` est donné, le pousse vers ce dépôt, qui doit être vide.
  `start: "remote"` : le dépôt donné, tel qu'il est, avec sa branche par défaut. Un échec ne laisse
  rien derrière lui.
- `PUT …/repository/remote` relie plus tard un dépôt distant vide, et y pousse toutes les
  branches ; `PUT …/repository/token` remplace le jeton, gardé seulement si une récupération avec
  lui passe ; `POST …/repository/fetch` reprend les branches du dépôt distant.
- `POST …/repository/branches`, `GET …/repository/tree` et `GET …/repository/file` : une branche
  depuis une autre (poussée), un dossier et un fichier d'une branche.
- Ce qui échoue répond `{ statusCode, problem, message }` : `executor_unavailable` (503),
  `remote_auth`, `remote_unreachable`, `remote_failed` (424), `remote_moved`, `remote_not_empty`,
  `has_remote`, `no_remote`, `workspace_exists`, `branch_exists`, `branch_moved` (409),
  `not_found`, `invalid`, `too_large`. `GET …/repository` répond même quand l'exécuteur se tait,
  avec `workspace: null`.
- Supprimer un projet supprime d'abord son espace dans l'exécuteur : s'il ne répond pas, 503, et
  le projet reste.
- L'image embarque la base du générateur (`dist/generator-base`, copiée par Rspack) et `oxfmt`,
  qui formate le monorepo de départ.

### Les brouillons

La table `drafts` garde les brouillons de l'éditeur, par projet, branche et chemin : leur texte
(null pour un fichier supprimé), le commit d'où ils partent (`base`) et le blob du fichier à ce
commit (`baseSha`, null pour un nouveau fichier).

- `GET …/repository/drafts?branch=` liste les brouillons d'une branche, avec leur genre (ajouté,
  modifié, supprimé), s'ils sont dépassés (`stale` : la branche a changé le fichier depuis) et
  s'ils gardent des marques de conflit. `GET …/drafts/file`, `PUT …/drafts` (le dernier
  enregistrement gagne) et `DELETE …/drafts` lisent, enregistrent et abandonnent un brouillon.
- `POST …/drafts/merge` fusionne un brouillon avec le fichier de la tête de la branche
  (`git merge-file` dans l'exécuteur) : il part alors de la tête.
- `POST …/repository/commits` commite les brouillons nommés, sur la tête de la branche, avec
  l'auteur que donne la page : refus `draft_stale` pour un brouillon dépassé, `draft_conflicts`
  pour un brouillon qui garde des marques. Les brouillons commités partent, sauf ceux enregistrés
  de nouveau entre-temps.

- **Les branches protégées (ADR 0020).** Chaque environnement porte la branche qu'il fait
  tourner (`branch`) et un drapeau `protected`, réglés dans son formulaire. La branche d'un
  environnement protégé refuse brouillons, fusions et commits (`branch_protected`, 409) : elle
  s'ouvre en lecture seule dans l'éditeur. Une fois GitHub ou GitLab reliés, leurs règles
  prendront le relais.

- **Les vérifications (ADR 0019).** Chaque commit de l'outil lance, en tâche de fond, les
  vérifications de sa branche dans l'exécuteur : installation (`pnpm install`), puis types et lint.
  `POST …/repository/checks` les relance, `GET …/repository/jobs` et `…/jobs/:jobId` en donnent
  l'état et la fin des journaux ; l'éditeur montre le dernier.

- **Le serveur de langage (ADR 0019).** `…/repository/lsp?branch=<branche>` est un WebSocket que
  l'éditeur ouvre : l'API le relaie à l'exécuteur avec son secret, que la console ne voit jamais,
  et lui passe ses fermetures telles quelles (4409 : la branche n'est pas encore installée). Il
  refuse une page d'un autre site (son `Origin`) et un nom qui n'est pas le sien (`Host`), comme
  toute requête ; un projet sans dépôt se ferme en 4404.

- **Dev (ADR 0020, 0021).** Un environnement « déployé par l'outil » (`deployedByTool`, un par
  projet) est Dev : l'exécuteur construit sa branche et lance chaque API du projet, avec sa base.
  L'API donne la clé de chaque API et prend l'adresse que l'exécuteur donne ; elle redéploie Dev
  après chaque commit sur sa branche, une récupération (ou un nouveau jeton) qui l'a déplacée,
  une API ajoutée ou retirée, ou un changement de branche. Un nouveau nom ne le redéploie pas.
  Un environnement qui devient Dev oublie les adresses et les clés saisies à la main ; celui qui
  cesse de l'être est vérifié en entier avant que l'exécuteur n'arrête son Dev.
  `GET …/environments/:environmentId/dev` dit le commit qui tourne, la tête de sa branche, son
  dernier déploiement et l'état de chaque API avec ses journaux ;
  `POST …/environments/:environmentId/dev/deploy` le redéploie. À la création d'un dépôt depuis
  le monorepo de départ, l'API fait écrire et commiter sa première migration par l'exécuteur ;
  elle répond une fois ce travail lancé, pour que la console suive aussitôt son installation.

Commandes : `pnpm turbo run dev --filter=@repo/api`, avec le `.env` qu'écrit `pnpm bootstrap`,
et `pnpm turbo run openapi --filter=@repo/api`, qui écrit `openapi.json` pour le client du
front.
