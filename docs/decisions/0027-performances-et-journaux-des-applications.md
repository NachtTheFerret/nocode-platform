# 0027. Les performances et les journaux des applications

Date : 12 décembre 2026. Statut : accepté le 12 décembre 2026. Le propriétaire l'avait demandé le
même jour : « dans le monitoring, on aura aussi tout ce qui est perf et logs ». Il a voulu cette
décision juste après le lot 4, puis l'a acceptée : « Oui, construis-le. Pour ce qui est logs, suis
les standards de l'industrie ». Il a approuvé dans la foulée les quatre paquets d'OpenTelemetry
qu'il faut pour ça. Ajoute la révision 9 de l'API d'administration.

## Contexte

Le Monitoring d'un environnement montre ses applications : si elles répondent, leur adresse, leur
révision. Il montre aussi ses runs : par heure, par workflow, ses échecs. Il ne dit rien de ce que
coûte une application quand elle tourne, ni de ce qu'elle écrit. Sa seule trace est une ligne
« Plus tard : métriques des applications (temps de réponse, mémoire) ». La conception n'en parle nulle
part. Elle laisse aussi ouverte, pour les routes d'API (section 7, étape 11), la question de ce que la
console montre d'une route, qui n'a pas de run : ses erreurs, ses durées.

Ce qui existe déjà :

- **Les API générées journalisent en JSON** sur leur sortie standard. Elles utilisent pino 10, et
  pino-http pour le journal des requêtes. Les en-têtes, la requête après `?`, l'URL et le corps
  d'une erreur HTTP, et le client de pg-pool sont retirés ou masqués. Le niveau se règle par
  `LOG_LEVEL`.
- **Dev garde la fin de ce qu'écrit chaque application** : 32 Ko par application dans l'exécuteur
  (`DEV_OUTPUT`). La console les montre dans « Journaux de … » ; c'est ce qui dit pourquoi une
  application n'a pas démarré.
- **L'outil ne lit un environnement que par l'API d'administration de ses applications**
  (ADR 0017, 0020) :
  - Local par le navigateur, sans passer par le serveur de l'outil ;
  - Dev, Staging et Production par l'outil, avec la clé qu'il garde.
- **L'outil n'héberge pas Staging ni Production** : le développeur les déploie chez l'hébergeur de son
  choix. L'outil ne voit pas leur sortie standard, ni leur machine.
- **Un projet peut n'avoir ni base ni moteur** (ADR 0025). Seule son API d'administration est sûre.

## Décision

### Chaque API se mesure elle-même, et l'API d'administration le dit (révision 9)

C'est le chemin de tout le reste. Il marche pareil pour les quatre environnements, Local compris. Il
ne demande ni service de plus ni base. L'outil relaie sans rien garder. Les mesures se font avec Node
seul ; les journaux suivent OpenTelemetry (section suivante).

- **`GET /admin/v1/metrics`** : ce que l'application mesure depuis son démarrage, en mémoire.
  - **Le processus**, relevé chaque minute :
    - la mémoire (RSS, tas utilisé) ;
    - le processeur (en % d'un cœur) ;
    - le retard de la boucle d'événements (p50, p99, par `monitorEventLoopDelay`), sans l'intervalle
      de sa propre mesure, que son histogramme compte ;
    - l'heure de démarrage.
  - **Les requêtes HTTP, par route**. Une route est sa méthode et son chemin déclaré
    (`GET /orders/:id`), jamais l'URL appelée : un identifiant n'en fait pas une route de plus. La
    réponse les nomme `method` et `route`, et compte les erreurs en `clientErrors` (4xx) et
    `serverErrors` (5xx) ; les noms sémantiques d'OpenTelemetry (`http.request.method`,
    `http.route`, `http.response.status_code`) restent ceux des traces (corrigé à l'audit du
    12 décembre 2026, le texte disait que la réponse les suivait). Pour chacune :
    - le nombre de requêtes ;
    - le nombre de réponses 4xx et 5xx ;
    - les durées p50, p95 et p99.
  - **Les intervalles :**
    - par minute sur la dernière heure, et par heure sur les dernières 24 h ;
    - les durées sont comptées dans les seuils qu'OpenTelemetry conseille pour
      `http.server.request.duration` (5 ms à 10 s), d'où se tirent les percentiles ;
    - la mémoire reste petite et ne dépend pas du trafic.
  - **Ce qui ne compte pas :**
    - les routes de l'API d'administration et `/health`, que l'outil et Docker appellent sans cesse ;
    - une requête qui ne trouve aucune route, comptée à part (« hors des routes »), pour qu'un robot
      qui balaie des adresses n'ajoute pas mille lignes.
- **`GET /admin/v1/logs`** : les dernières lignes que l'application a écrites.
  - Ce sont les lignes de pino, telles qu'elles partent sur la sortie standard (section suivante).
    Pino écrit dans deux flux, la sortie et un tampon tournant (`pino.multistream`). Elles ont donc
    déjà les en-têtes, la requête après `?` et les secrets masqués.
  - **Le tampon** garde 2 000 lignes ou 1 Mo, la première limite atteinte. Une ligne longue est coupée
    à 8 Ko.
  - **Chaque ligne a un numéro croissant.** `after` lit ce qui suit, pour que la console relise en
    direct sans tout reprendre.
  - **Les filtres :** `level` (à partir de ce niveau) et `q` (des mots). `traceId` lit les lignes
    d'une trace, donc d'une requête. `runId` lit celles d'un run qui le portent (le moteur l'écrit
    déjà sur ses avertissements).
- **Ce qu'elle dit d'elle-même :** `meta` ajoute l'heure de démarrage et un identifiant d'instance tiré
  au démarrage. La console peut ainsi dire « depuis son démarrage il y a 2 h » et voir qu'une
  autre instance a répondu.

### Les journaux : OpenTelemetry

Le standard de l'industrie pour les journaux, les traces et les métriques est OpenTelemetry, du CNCF :
un modèle de données, des conventions de nommage, un protocole (OTLP) que reçoivent tous les services
du marché, et des SDK. Les API générées le suivent.

- **Une ligne JSON par événement, sur la sortie standard**, comme le veulent les douze facteurs :
  l'hébergeur la recueille sans rien régler. C'est la ligne de pino :
  - `level` en nombre, que les collecteurs savent lire ;
  - `time` en ISO 8601, en UTC ;
  - `msg` ;
  - et, sur toute ligne écrite pendant une requête ou un travail tracé, les champs de corrélation
    que fixe la spécification : `trace_id`, `span_id`, `trace_flags`.
- **Chaque requête reçue ouvre une trace** (W3C Trace Context) :
  - un appelant qui envoie `traceparent` la continue ;
  - les appels HTTP sortants faits par le module `http` de Node la propagent. Les étapes
    `httpRequest`, elles, appellent par le `fetch` de Node (undici), que l'instrumentation HTTP ne
    voit pas : elles ne la propagent pas encore (relevé à l'audit du 12 décembre 2026 ; à trancher
    par le propriétaire : l'instrumentation d'undici est une dépendance de plus) ;
  - `/health` et l'API d'administration n'en ouvrent pas : Docker et l'outil les appellent sans cesse.
- **Le journal d'accès** (une ligne par requête, de pino-http) laisse de côté `/health` et les
  lectures de l'API d'administration, que la console fait toutes les quelques secondes : elles
  rempliraient le tampon. Les écritures de l'API d'administration y restent.
- **L'export passe par le SDK Node d'OpenTelemetry et OTLP**, réglé par les variables standard :
  `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME`,
  `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`,
  `OTEL_METRICS_EXPORTER`, `OTEL_SDK_DISABLED`.
  - **Sans point d'arrivée réglé, rien ne part.** Les traces vivent le temps de donner leur
    `trace_id` aux lignes, et les journaux restent sur la sortie standard.
  - **Avec un point d'arrivée**, journaux, traces et métriques de l'instrumentation HTTP vont au
    collecteur ou au service choisi (Grafana, Datadog, Elastic, Honeycomb…), qui les garde et les
    cherche. Le projet n'a rien d'autre à changer.
- **La ressource :**
  - `service.name` vaut l'identifiant de l'application (`api`), sauf si `OTEL_SERVICE_NAME` ou
    `OTEL_RESOURCE_ATTRIBUTES` le donne ;
  - `service.instance.id` est l'instance que dit `meta`.
- **OpenTelemetry démarre avant le reste de l'application.** Il patche `http` et pino à leur
  chargement : `main.ts` importe d'abord `telemetry.ts`, puis le serveur. Ça marche avec tous
  les lanceurs : Docker, Dev, `pnpm dev`.
- **Les paquets**, dans le projet généré seulement, pas dans l'outil :
  - `@opentelemetry/api` 1.10.0 ;
  - `@opentelemetry/sdk-node` 0.302.0 ;
  - `@opentelemetry/instrumentation-http` 0.302.0 ;
  - `@opentelemetry/instrumentation-pino` 0.72.1.

### Dans la console

- **Le Monitoring de l'environnement** ajoute deux sections, sous ses runs, pour une API à la fois
  (la première déployée, ou celle choisie) :
  - **« Performances »** : sa mémoire, son processeur et le retard de sa boucle d'événements, sur
    l'heure ou les 24 h, chacun sur son graphique ; puis le tableau de ses routes, avec requêtes,
    erreurs, p50, p95, p99, et une mini-courbe comme les workflows.
  - **« Journaux »** : les 200 dernières lignes, relues au rythme du direct (le réglage de la liste
    des runs), avec le niveau et des mots pour filtrer. Une ligne s'ouvre sur son JSON ; sa trace
    filtre les lignes de sa requête ; un `runId` mène à son run.
- **La page d'une API** a les onglets « Performances » et « Journaux ». L'encadré « Ressources, à
  venir » disparaît : un site n'est pas mesuré (plus bas).
- **Une route d'API** (étape 11 de la conception) répond ainsi à sa question ouverte : sa page montre
  ses requêtes, ses erreurs et ses durées par ces mesures, et ses erreurs dans les journaux.
- **Dev garde son tampon de l'exécuteur** pour une application qui ne démarre pas. Elle ne peut pas
  répondre à son API d'administration : ses journaux viennent alors de l'exécuteur, comme aujourd'hui.
- **Un projet d'avant la révision 9** répond 502 `outdated`, et la console dit de le régénérer, comme
  pour les statistiques.

### La sécurité

- **Les journaux peuvent porter des données personnelles** : un e-mail dans un message d'erreur, un
  corps de requête qu'un développeur journalise. Ils sont lus avec la clé d'administration, comme les
  données. L'outil les relaie sans les garder ni les journaliser lui-même.
- **Sur un environnement protégé** (Staging, Production), les journaux se lisent comme le reste : la
  protection porte sur les écritures.
- **Le masquage reste celui du logger** (`createLoggerOptions`). Ce qu'il ne retire pas sort tel quel,
  dans la console comme chez l'hébergeur.

## Ce que cette décision ne fait pas, et pourquoi

- **Rien n'est gardé au-delà d'un redémarrage, ni sommé entre instances.** Une Production derrière un
  répartiteur avec trois instances répond par l'une d'elles. La console dit laquelle et depuis quand,
  sans prétendre parler de toutes. Pour garder l'historique et sommer les instances, il faudrait que
  chaque instance écrive ses comptes par minute dans la base du projet, dans un schéma à elle. Ce
  serait une décision à part, si un vrai projet le demande : elle suppose une base, que le projet
  minimal n'a pas toujours.
- **Les journaux ne vont pas dans Postgres.** Écrire chaque ligne dans la base du projet chargerait la
  base qui porte les runs (« Postgres source de vérité » du moteur) pour un usage qu'elle ne sert pas
  bien : volume, purge, recherche. L'hébergeur de Staging et de Production garde déjà la sortie standard.
  La console montre la fin récente ; l'histoire reste chez l'hébergeur.
- **L'outil n'héberge pas de collecteur.** OpenTelemetry exporte vers celui du développeur. Recevoir
  et garder les journaux et les traces (Grafana, Loki, Tempo) est un service à part, que l'outil ne
  devient pas : il ne garde que la fin des journaux, lue par l'API d'administration.
- **Les applications n'envoient rien à l'outil.** Il faudrait que l'outil soit joignable depuis
  Production, qu'il authentifie chaque application et qu'il garde dans sa base les données des projets.
  Sa base est réservée à l'outil (ADR 0020).
- **Les sites (`web`) ne sont pas mesurés.** Un site est un ensemble de fichiers servis tels quels :
  ses performances sont celles de l'hébergeur ou du navigateur (Web Vitals), une autre question.

## Ce que le propriétaire a tranché

Le 12 décembre 2026, sur les quatre questions de la proposition :

1. **Le chemin** : les mesures en mémoire par l'API d'administration, comme proposé.
2. **Le tampon des journaux** : 2 000 lignes ou 1 Mo par application, comme proposé.
3. **Un lien vers les journaux de l'hébergeur** : pas dans cette révision. L'export OTLP mène déjà
   les journaux là où le développeur les garde ; un lien saisi dans les réglages pourra venir ensuite.
4. **La place dans la feuille de route** : construite maintenant, avant les étapes 9 à 12 de la
   conception.

## Conséquences

- Les mesures coûtent peu à chaque API : un compteur par requête, un relevé par minute et le tampon
  des journaux. Rien ne s'écrit sur le disque ni dans la base.
- Un redémarrage remet les mesures à zéro : la console dit depuis quand elle compte.
- OpenTelemetry coûte une trace par requête et un peu de mémoire. `OTEL_SDK_DISABLED=true` le coupe :
  les lignes perdent alors leur `trace_id`, rien d'autre ne change.
- Le Monitoring couvre tout ce que l'outil peut lire d'un environnement sans l'héberger. Le reste
  reste chez l'hébergeur.
