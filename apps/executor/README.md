# @repo/executor

Le serveur d'exécution de l'outil ([ADR 0020](../../docs/decisions/0020-environnements-executeur-et-conventions.md)) :
il tient le dépôt git de chaque projet, et fait tourner son Dev. App NestJS 12, construite par
le CLI Nest avec Rspack, comme l'API.

Seule l'API l'appelle, avec le secret `EXECUTOR_SECRET` en `Authorization: Bearer` : sans lui,
401 ; tant qu'il n'est pas défini, 503 sur toute action. Il n'exécute aucune commande que
l'API choisit : chaque route est une suite fixe de commandes git.

## Les espaces de travail

`WORKSPACES_DIR` est hors de tout dépôt : `/data/workspaces` dans l'image, et par défaut
`~/.nocode-platform/workspaces` sur la machine d'un développeur. Dans un dépôt, son `.gitignore`
cacherait les fichiers des projets à leurs propres outils : leur lint n'en trouverait aucun.
L'exécuteur le signale à son démarrage. Les copies de travail de la plateforme partagent ce
dossier, comme elles partagent la base de dev. Il n'est pas dans `AppData` sous Windows : ce
qu'une application empaquetée lance (l'application Claude par exemple) y écrit dans un dossier à
elle, que le même exécuteur lancé d'un terminal ne voit pas.

Chaque projet a un dossier, `WORKSPACES_DIR/<id du projet>`, avec un dépôt git nu,
`repo.git` : chaque branche se lit et reçoit des commits sans checkout, et deux actions sur deux
branches ne se marchent pas dessus.

| Route (`/v1/projects/:projectId/…`) | Action                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| `PUT workspace`                     | Crée l'espace : dépôt vide sur sa branche par défaut, ou les branches d'un dépôt distant       |
| `GET workspace`, `DELETE workspace` | Sa branche par défaut, son dépôt distant et ses branches ; le supprime                         |
| `POST branches`                     | Crée une branche depuis une autre, poussée s'il y a un dépôt distant                           |
| `GET tree`, `GET file`              | Le contenu d'un dossier, d'un fichier (texte UTF-8, sinon binaire sans contenu ; 2 Mo au plus) |
| `POST commits`                      | Écrit des fichiers et en supprime, en un commit, puis le pousse                                |
| `POST status`                       | Le blob de chaque chemin à la tête d'une branche : les brouillons qu'elle a dépassés           |
| `POST merges`                       | Un brouillon fusionné à trois avec le fichier de la tête (`git merge-file`), conflits marqués  |
| `POST fetch`                        | Reprend les branches du dépôt distant : il fait référence                                      |
| `PUT remote`                        | Relie un dépôt distant vide à un projet qui n'en avait pas, et y pousse toutes ses branches    |

- Un commit dit sur quel commit il a été préparé (`parent`) : si la branche a bougé depuis, 409,
  et rien n'est écrit. Il ne change que les fichiers qu'il nomme : un fichier à la place d'un
  dossier, qui l'effacerait, est refusé.
- Un commit part d'abord sur le dépôt distant, puis sa branche avance dans l'espace. Un push
  refusé (le dépôt distant a bougé) la laisse où elle est : 409, à refaire après un `fetch`.
  L'espace ne montre jamais un commit que le dépôt distant n'a pas.
- Les dépôts distants sont en `https`, sans identifiants dans l'adresse : le jeton passe à
  chaque requête, et seule la commande git qui en a besoin le voit (`GIT_ASKPASS`).
- Un projet fait une action à la fois (un commit, une branche, une fusion, un `fetch`), et se lit
  pendant ce temps : ouvrir un fichier n'attend pas un dépôt distant lent. Sa création et sa
  suppression se font seules. Deux projets ne s'attendent pas.
- `DELETE workspace` arrête d'abord tout ce que le projet fait tourner (la commande de son
  travail, ses serveurs de langage, son Dev, puis tout processus de son utilisateur) : il
  n'attend pas la fin d'une étape longue, et les étapes suivantes sont sautées.
- Un refus 409 porte un `code` (`branch_moved`, `remote_moved`, `remote_not_empty`…), un 404
  d'espace absent `no_workspace`, un 502 la `reason` du dépôt distant : l'API en tire le message
  de la page. Un dépôt relié garde sa branche par défaut. Une requête porte 64 Mo au plus.

## Les vérifications

`POST jobs` (`{ kind: "checks", branch }`) vérifie une branche en tâche de fond, comme une CI
(ADR 0019) : `GET jobs` et `GET jobs/:jobId` en donnent l'état, la dernière d'abord.

1. **Le code** : la tête de la branche dans `work/<branche>` du dossier du projet (`git read-tree
   -u --reset`) ; ce que git n'y a pas écrit (`node_modules`) reste d'une fois sur l'autre.
2. **L'installation** : `pnpm install`, avec un magasin pnpm propre au projet.
3. **Les vérifications** : `pnpm` suivi de `CHECK_ARGS` (`turbo run typecheck lint` par défaut).

Chaque étape tourne sous l'utilisateur du projet, en priorité basse (`nice`), avec
`JOB_STEP_TIMEOUT_MS` au plus (15 min) ; elle garde la fin de ce qu'elle a écrit, que le travail
montre déjà pendant qu'elle tourne (l'installation, les vérifications, la construction de Dev,
drizzle-kit), ses deux sorties dans l'ordre où elles viennent ; à la fin, sa sortie standard puis
sa sortie d'erreur prennent la place. Une étape
arrêtée (trop longue, trop de sortie) la garde aussi, suivie de la raison et de la limite
dépassée ; l'arrêt emporte ce que la commande a lancé (son groupe de processus, sous Linux), et
un processus laissé derrière elle qui tiendrait sa sortie ne la retient pas plus de 2 s, sans
changer son code de sortie. Une étape en échec saute les suivantes. L'arrêt de l'exécuteur
arrête la commande en cours, et les serveurs de langage : les étapes suivantes sont sautées, et
Dev ne démarre plus. Un travail à la fois par projet, à part des actions sur son dépôt, qui ne
l'attendent pas. Les travaux vivent en mémoire : un redémarrage les oublie.

Le dossier d'une branche, et ceux au-dessus qui manquent, sont faits par l'utilisateur du projet
(`mkdir -p`) ; l'index git du dossier est à côté, `work/<branche>~.index`, un nom qu'aucune
branche ne prend (l'ancien `work/<branche>.index` est repris, que la branche vienne avant
`<branche>.index`, dont il occupe le dossier, ou après).

## Les migrations

`POST jobs` (`{ kind: "migrations", branch, name?, message, author, token?, hints? }`) écrit les
migrations d'un projet avec son propre drizzle-kit, comme `pnpm bootstrap` sur la machine d'un
développeur, puis commite ce qu'il a écrit sur la branche :

1. **Le code** et **l'installation**, dans le même dossier que les vérifications ;
2. **La génération** : `pnpm --filter @repo/db db:generate`, avec `--name` s'il est donné, et
   `--hints` avec les réponses données (`hints`, renommage ou ajout). Son entrée n'est jamais un
   terminal : drizzle-kit ne pose pas de question. Un changement qu'il ne sait pas distinguer d'un
   renommage l'arrête sans rien écrire (son rapport `missing_hints` ; pnpm finit alors par le
   code 1, pas 2). Le travail garde alors ses questions (`questions`), lues par deux passes à
   blanc (`--output json --explain`) : ce qui reste à répondre, puis ce que la réponse « ajout »
   à tout supprimerait, les tables et colonnes qu'une partie nouvelle peut renommer. Les réponses
   passent par le shell de pnpm : leurs noms ne tiennent que des lettres, chiffres et `_` ;
3. **Le commit** des fichiers de `packages/db/migrations` que la tête de la branche n'a pas, ou
   a autrement, sur le commit d'où ils viennent : une branche qui a bougé entre-temps le refuse.
   Rien de nouveau : pas de commit. Git les liste et les lit, sous l'utilisateur du projet,
   jamais l'exécuteur : un lien symbolique, plus de 1000 fichiers ou un fichier de plus de 2 Mo
   font échouer l'étape.

L'API le lance à la création d'un dépôt depuis le monorepo de départ (`init`) : sans sa première
migration, Dev ne peut pas le construire ; après un commit de l'outil qui change les tables ; et
avec les réponses de l'éditeur aux questions de la précédente.

## Le serveur de langage

Un WebSocket, `/v1/projects/:projectId/lsp?branch=<branche>`, que seule l'API ouvre, avec le
secret en `Authorization: Bearer`. Chaque connexion lance le serveur de langage du TypeScript 7 du
projet (`tsc --lsp --stdio`, le `tsc` que ses vérifications lancent) :

- dans `work/<branche>`, le dossier que les vérifications de la branche ont installé, sous
  l'utilisateur du projet, en priorité basse, sans rien de l'environnement de l'exécuteur ;
- les messages du protocole passent tels quels, leurs fichiers nommés `file:///projet/…` du côté
  de l'éditeur : jamais un chemin de cette machine ;
- trois à la fois par projet au plus ; une connexion muette 30 min se ferme ; le serveur s'arrête
  avec elle.

Les refus ferment la connexion avec un code que l'éditeur lit : 4401 sans le secret, 4400 une
branche ou un projet invalides, 4404 sans espace, 4409 une branche pas encore installée, 4429 trop
de connexions, 4408 l'inactivité, 4500 un serveur qui s'arrête.

## Dev

`PUT dev` (`{ branch, apps: [{ id, adminKey }] }`) déploie le Dev d'un projet (ADR 0020, 0021) :
l'API donne sa branche et la clé d'administration de chaque API ; l'exécuteur répond aussitôt
202, avec le port de chaque application et le travail à suivre (`kind: "dev"`). Chaque
déploiement redonne tout. `GET dev` dit sa branche, le commit qui tourne et l'état de chaque
application (en marche, relancée, arrêtée, la fin de ce qu'elle a écrit) ; `DELETE dev` retire
aussitôt sa configuration et arrête ses applications, puis supprime ses dossiers, sa base et son
utilisateur Valkey après le travail en cours (404 `no_dev` sans Dev). Un déploiement demandé
ensuite passe après.

1. **Le code** : la tête de la branche dans `dev/a` ou `dev/b`, le dossier qui ne tourne pas.
   Une branche que le dépôt n'a pas est faite depuis sa branche par défaut (et poussée avec le
   jeton) : dans le travail, donc après ceux d'avant, la première migration comprise.
2. **L'installation** : `pnpm install`, avec le magasin du projet.
3. **La construction** : `pnpm turbo run build`, filtré sur ses applications. Sans application,
   ni installation ni construction ; le code, la base et le démarrage ont lieu (le commit est
   noté, les anciennes applications s'arrêtent).
4. **La base** : un rôle et une base Postgres au nom de l'utilisateur du projet, qui n'atteint
   que la sienne et ne crée ni rôle ni base ; un utilisateur Valkey limité aux clés et canaux de
   son préfixe, sans les commandes `dangerous` (`KEYS`, `FLUSHALL`, `CONFIG`…).
5. **Le démarrage** : les anciennes applications s'arrêtent, les nouvelles partent de l'autre
   dossier (`node dist/main.js` dans `apps/<id>`, sous l'utilisateur du projet, en priorité
   basse, 512 Mo de mémoire JavaScript), puis chacune doit répondre `/health` dans
   `DEV_START_TIMEOUT_MS` (2 min) : elle migre sa base d'abord.

- Une construction en échec laisse tourner le dernier Dev construit.
- Les configurations changent une à la fois (les ports d'un projet dépendent de ceux des
  autres) ; le démarrage relit la sienne et n'y change que le dossier, le commit et l'heure :
  de deux déploiements de suite, le dernier demandé garde ses clés. Un fichier illisible est
  écarté et signalé, les autres Dev continuent.
- Chaque application reçoit `PORT`, `DATABASE_URL`, `VALKEY_URL`, `VALKEY_PREFIX`,
  `ADMIN_API_KEY`, `NODE_ENV=production`, et rien de l'environnement de l'exécuteur. Son port
  (`DEV_PORTS`, 4100 à 4999) reste le même d'un déploiement à l'autre.
- Une application qui s'arrête repart après 1 s, puis une attente qui double, jusqu'à 30 s.
- Au démarrage de l'exécuteur, chaque Dev repart de sa dernière construction, après l'arrêt des
  processus qu'un arrêt brutal de l'exécuteur aurait laissés à l'utilisateur du projet : dans le
  travail du projet, avant toute requête, si bien qu'un déploiement demandé passe après.
- La configuration de chaque Dev (ses clés, ses mots de passe, ses ports) est dans
  `WORKSPACES_DIR/.dev/<id du projet>.json`, que root seul lit : pas dans le dossier du projet,
  que son utilisateur pourrait changer.
- Les bases se font avec `DEV_DATABASE_URL` (un rôle qui peut créer des rôles et des bases) et
  `DEV_VALKEY_URL` (un utilisateur qui peut lancer `ACL SETUSER`) ; sans les deux, 503
  `dev_unavailable`. Dans l'image, le superviseur donne à l'exécuteur un rôle et un utilisateur
  à lui ; en développement, `pnpm bootstrap` écrit ceux de `docker/compose.yaml`.

## Sécurité

- Les chemins et les noms de branches sont vérifiés avant git : pas de `..`, de chemin absolu,
  de `.git`, de caractère de contrôle, rien que git lirait comme une option ; pas de partie de
  branche qui finit par `.lock`, ni de `.` à la fin.
- Le script `GIT_ASKPASS` est dans un dossier fait pour lui à chaque démarrage (`mkdtemp`),
  que seul l'exécuteur peut changer, retiré à son arrêt.
- Les commandes partent sans shell, avec un environnement minimal (rien de celui de l'exécuteur,
  son secret surtout), sans hook, sans la configuration git de la machine, avec une limite de
  durée (`COMMAND_TIMEOUT_MS`) et de sortie.
- Dans l'image de l'outil (ADR 0021), l'exécuteur tourne en root : il crée un utilisateur système
  par projet (`p_` et 24 chiffres hexadécimaux de son id), qui possède son dossier, fermé aux
  autres, et lance les commandes du projet sous cet utilisateur (`ISOLATE`, `auto` par défaut :
  en root sous Linux seulement).
- Les utilisateurs vivent dans le conteneur, les dossiers dans le volume : dans un nouveau
  conteneur (une mise à jour), l'exécuteur refait à son démarrage l'utilisateur de chaque projet,
  avec les numéros du propriétaire de son dossier. Sans cela, un projet pourrait prendre ceux d'un
  autre, et lire ses fichiers. Un dossier que root possède encore (une création jamais finie)
  n'en prend pas avant eux. Un espace absent n'a pas d'utilisateur : il n'en reçoit pas.
- L'exécuteur ne lit ni ne crée rien, en root, dans ce que le code d'un projet a pu écrire : les
  dossiers des branches sont faits par l'utilisateur du projet, l'index qu'un ancien exécuteur
  gardait à côté d'eux est déplacé par lui, les migrations sont lues par git sous cet
  utilisateur. Un lien qu'il y aurait posé ne mène nulle part où cet utilisateur n'écrit ou ne
  lit pas déjà.
- Il n'écoute que sur `127.0.0.1` ; le code des projets, qui tourne dans le même conteneur, n'a
  pas son secret.

## Développement

- `pnpm turbo run dev --filter=@repo/executor` : `pnpm bootstrap` écrit d'abord son `.env`, avec
  le même `EXECUTOR_SECRET` que celui de `apps/api`.
- Port 3200 par défaut (`PORT`), sur `127.0.0.1` (`HOST`).
- Git 2.36 ou plus : `GET file` lit un fichier en un seul processus, `git cat-file
  --batch-command`, questionné une ligne après l'autre (la tête de la branche, puis le chemin
  dans ce commit et sa taille, puis le contenu d'un blob qui n'est pas trop gros). Sous Windows,
  chaque processus git coûte environ 30 ms à l'exécuteur lancé d'un terminal : les cinq d'avant
  faisaient attendre 170 ms chaque ouverture de fichier et chaque formatage de l'éditeur.
- Les tests lancent le vrai git, sur des dossiers temporaires, avec des dépôts distants locaux
  (`ALLOW_FILE_REMOTES`, réservé aux tests). Ceux de Dev ont besoin de `pnpm infra:up` : ils
  font de vraies bases dans le Postgres et le Valkey de développement.
- Les `@repo/*` sont bundlés : leurs dépendances externes doivent aussi être déclarées ici
  (voir `docs/decisions/0004-dependances-des-apps-bundlees.md`).
- Image : celle de l'outil, le `Dockerfile` de la racine (`docs/user/installation.md`).
