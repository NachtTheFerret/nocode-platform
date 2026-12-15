# 0022. L'inscription des applications et les versions des workflows

Date : 22 novembre 2026. Statut : accepté. Complète la section « Versioning des workflows » de la
conception et l'ADR 0019, et change un point de l'ADR 0017 : une seule clé par environnement.

## Contexte

Sur la maquette, le propriétaire a trouvé le système de versions « encore trop flou » : il veut des
certitudes, et l'interface en parle trop peu. Il a aussi proposé une API d'administration à part,
générée avec le projet, pour ne plus imposer une API à la création et tout administrer au même
endroit.

Ce qui existe aujourd'hui :

- le numéro `version` du décorateur `@Workflow`, écrit à la main (1 par défaut) ;
- chaque run garde la version qui l'a créé ;
- au démarrage, chaque application écrit les versions de ses workflows, et la version de son code
  devient la courante : les nouveaux runs la prennent ;
- un worker qui n'a pas le code d'une version laisse le run à un autre.

Ce qui était décidé sans être construit : la comparaison de deux versions du code, l'ancien code
gardé à côté, l'avertissement au déploiement, le statut « bloqué : version absente » et le retrait
des anciennes versions. D'où deux dangers réels :

- **une version oubliée** : les runs pas finis rejouent le nouveau code et partent de travers ;
- **un ancien fichier supprimé** : ses runs attendent pour toujours, avec une ligne de journal pour
  seule trace.

L'audit a ajouté un troisième point : pendant un déploiement progressif, une instance plus ancienne
qui démarre fait redescendre la version courante.

## Décision

### Les applications s'inscrivent dans la base

- **Une table `wf.instances`** dans la base des projets générés, une ligne par processus qui tourne :
  - `id` (uuid, l'identifiant de l'instance) ;
  - `app` (l'identifiant de l'application, son dossier `apps/<id>`) ;
  - `commit` (celui que le processus fait tourner, ou null s'il est inconnu) ;
  - `started_at`, puis `seen_at`, son signe de vie, toutes les 10 s, à l'heure de Postgres ;
  - `description` (jsonb) : ce que dit aujourd'hui `GET /admin/v1/app` (workflows, routes, émissions,
    attentes, événements, versions).

  Les lignes qu'on n'a pas vues depuis 24 h sont effacées par n'importe quelle instance.

- **Une application est en marche** si l'une de ses instances a été vue il y a moins de 30 s (trois
  signes de vie). L'horloge de Postgres sous Docker, qui recule d'environ une seconde, ne compte pas
  à cette échelle.
- **N'importe quelle API d'un environnement répond pour tout le projet** : ses applications, leur
  commit, leur santé et leurs workflows, lus dans cette table (une révision 6 de l'API
  d'administration). `GET /admin/v1/app` reste, pour les projets plus anciens.
- **Une seule clé par environnement.** Toutes les API d'un environnement partagent la même
  `ADMIN_API_KEY`, comme `pnpm bootstrap` le fait déjà en local. L'outil garde une clé scellée par
  environnement, et essaie les adresses de ses API l'une après l'autre. Chaque application garde son
  adresse : pour les liens, pour « Essayer » une route, et pour la santé d'une application web, qui
  n'écrit pas dans la base et reste interrogée en HTTP.
- **Le commit** vient d'une variable `APP_COMMIT` posée au déploiement : par l'exécuteur pour Dev,
  par le build de l'hébergeur pour Staging et Production. Local le lit avec git au démarrage. Sans
  elle, la console dit « commit inconnu ».
- **Le mode test reste dans chaque application**, en développement : ses points d'arrêt sont dans sa
  mémoire.

### L'administration reste dans chaque API

- **`/admin/v1` reste un module de chaque API** (`apps/api/src/admin` de la base). Son code est
  dans le dépôt, lisible et extensible ; ses routes sont listées dans la page API de la console,
  marquées « système ».
- **Une application d'administration à part (`apps/admin`) est mise de côté.** Elle coûterait un
  processus de plus à héberger dans chaque environnement, chaque application garderait de toute façon
  son identité et son mode test, et un projet sans API n'a pas de runs à administrer. Ses gains
  s'obtiennent par l'inscription : une adresse et une clé par environnement, une administration
  lisible. Si un jour il le faut, le module passe dans sa propre application sans être réécrit.
- **Pas de workflows « système » pour l'administration.** Elle doit répondre quand le moteur va mal,
  et passer par lui ajouterait des runs et du bruit. Pour ne pas fausser les statistiques, la
  console a un filtre d'affichage, « Masquer des statistiques », par workflow, gardé dans l'outil
  par projet comme les vues enregistrées.

### Les versions

La règle, dite telle quelle dans l'interface : **« Un run garde jusqu'au bout le code avec lequel il
a démarré. »**

1. **L'outil fixe le numéro, jamais l'utilisateur.** À chaque commit fait dans l'outil, il compare le
   modèle des étapes de chaque workflow durable à celui du commit précédent, avec les règles de la
   conception (section 3). Sur un changement cassant, il augmente le `version` du décorateur et garde
   l'ancien code à côté, dans `<slug>.v<N>.workflow.ts`, sa classe renommée
   (`FulfillOrderWorkflowV3`) et déclarée dans le même module, dans le même commit. La fenêtre de
   commit le dit, avec la raison (« étape label supprimée »). Un changement compatible ne change rien.
2. **Le code écrit hors de l'outil** passe par les vérifications après chaque commit et par
   `nocode check` : un changement cassant sans nouvelle version est une erreur, « changement cassant
   sans nouvelle version », avec « Créer la version N » dans l'éditeur, qui écrit le fichier gardé.
3. **Avant un déploiement**, `nocode check --env <environnement>` et la console disent combien de runs
   pas finis restent sur chaque ancienne version.
4. **Retirer une ancienne version est proposé, jamais automatique.** Quand plus aucun run pas fini ne
   l'utilise, dans tous les environnements que l'outil lit, le panneau Problèmes le note
   (« fulfill-order.v3.workflow.ts peut être retiré ») avec « Retirer », qui met la suppression dans
   les Changements. Un environnement qui ne répond pas suspend la proposition. Le statut de la
   version (`workflow_versions.status`) passe de `draining` à `retired` quand son code n'est plus
   déployé nulle part.
5. **Une version absente bloque ses runs, et on le voit.** Un run pas fini dont la version n'est dans
   le code d'aucune instance en marche (lu dans `wf.instances`) prend le statut `blocked` (« Bloqué ·
   version absente »). `runs.status` est un texte : pas de migration. Il repart seul quand le code
   revient. La console propose deux sorties : restaurer le fichier depuis le commit où il était
   encore, ou annuler le run (lot 4).
6. **La version courante ne descend jamais toute seule.** Au démarrage, une application ne fait
   que la monter, jusqu'à la version de son code. L'exception reste la version HTTP d'un workflow qui
   était durable (conception, section 5). Après un retour en arrière, les nouveaux runs se créent
   sur une version absente et sont bloqués, ce qui se voit ; la console propose « Revenir à vN »,
   une action qui écrit la version courante (lot 4).
7. **Les versions se voient partout :**
   - dans l'en-tête d'un workflow, « v4 · abc1234 » : le commit qui a créé la version, que
     l'exécuteur trouve dans git, sert d'identifiant unique ;
   - un onglet Versions : pour chacune, pourquoi elle existe, son commit et sa date, ses runs pas
     finis par environnement, et son état (courante, en vidage, retirée) ;
   - sur la page d'un run d'une ancienne version : « v3 · ancienne version : ce run garde le code avec
     lequel il a démarré » ;
   - la colonne et la facette Version de la liste des runs ;
   - la ligne de la fenêtre de commit, et une page d'aide, « Comment marchent les versions ».

## Conséquences

- **La table `wf.instances` est ajoutée à la base des projets générés**, avec la révision 6 de l'API
  d'administration. Un projet existant la reçoit par sa prochaine migration (`db:generate`).
- **Dans l'outil, la clé passe des déploiements aux environnements.** C'est une migration qui déplace
  des données, écrite à la main comme celle de l'ADR 0017 : elle sera soumise au propriétaire quand
  elle sera écrite.
- **Le `version` du décorateur est écrit par l'outil.** Un développeur peut encore l'écrire à la main :
  la vérification le contrôle.
- **La comparaison des versions a besoin du modèle des étapes** : elle vient avec l'index des éléments
  (ADR 0020, prochaine étape).
- **Le commit de Staging et de Production dépend de l'hébergeur**, qui doit poser `APP_COMMIT` au
  build ; le Dockerfile des applications générées prend un argument de build pour cela.
- **L'API d'administration à part reste une porte ouverte**, pas un projet.

## Mise en œuvre

Cette partie suit ce qui est construit ; elle ne change pas la décision.

- **14 décembre 2026 : la version courante ne descend plus.** Au démarrage, une instance garde la
  plus haute des deux : la sienne et celle de la base.
- **14 décembre 2026 : le commit.**
  - Il est donné par `meta.commit` en révision 11 de l'API d'administration. La révision 6 que
    cette ADR prévoyait a été prise entre-temps par les tables.
  - `APP_COMMIT` est posée par l'exécuteur pour Dev, et le Dockerfile la prend en argument de build.
  - Local lit le commit dans les fichiers de git.
  - Le Monitoring le montre à côté de la révision.
- **14 décembre 2026 : `wf.instances`.**
  - Révision 12 : `GET /admin/v1/instances` donne les processus de toutes les applications. Pour chacun, il dit son commit, sa description et s'il tourne encore (vu il y a moins de 30 s).
  - Le signe de vie part dès que l'application démarre, toutes les 10 s. Une instance qui s'arrête efface sa ligne. Une ligne qu'on n'a pas vue depuis 24 h est effacée.
  - Le Monitoring dit combien d'instances de chaque API sont en marche.
  - La clé unique par environnement viendra ensuite.
- **14 décembre 2026 : le statut « bloqué ».**
  - Révision 13. Un worker qui n'a pas le code d'un run dû le bloque si aucun processus en marche de `wf.instances` ne garde sa version. Sans aucun processus inscrit, le run reste dû : rien ne dit que la version manque.
  - Chaque signe de vie d'un processus remet en file les runs bloqués des versions que son code garde. Ils repartent donc au plus tard 10 s après le retour du code.
  - La console l'écrit « Bloqué · version absente » et propose « Annuler ». Restaurer le fichier depuis un commit viendra avec la version fixée au commit.
- **14 décembre 2026 : l'état des versions.**
  - Révision 14. À chaque signe de vie, l'état de chaque version suit les processus en marche : la courante `active`, une plus ancienne `draining` tant qu'un processus en marche garde son code, `retired` sinon. Si son code revient, elle redevient `draining`.
  - L'API d'administration donne aussi les runs pas finis de chaque version. L'onglet Versions montre les deux.
  - « Retirer », qui met la suppression du fichier gardé dans les Changements, viendra avec la version fixée au commit, qui crée ce fichier.
- **14 décembre 2026 : la version fixée au commit.**
  - La comparaison suit les règles de la conception (section 3). Elle ne voit pas encore une valeur lue après une transaction qui ne la rendait pas.
  - Au commit dans l'outil, la fenêtre annonce qu'un workflow passe en version N et pourquoi. Elle écrit l'ancien code dans `<slug>.v<N>.workflow.ts`, sa classe renommée et déclarée dans le module, monte le `version` du nouveau, puis commite le tout.
  - Un workflow écrit avec `defineWorkflow` est refusé : sa classe ne peut pas être renommée.
  - Viendront ensuite : l'erreur « changement cassant sans nouvelle version » pour le code écrit hors de l'outil, « Retirer » et la restauration depuis un commit.
- **14 décembre 2026 : l'erreur pour le code écrit hors de l'outil.**
  - L'index d'une branche compare chaque workflow au commit où sa version a commencé : le plus ancien, en remontant les premiers parents, où le fichier a le même `version`.
  - Un changement cassant y est l'erreur « changement cassant sans nouvelle version », dans le panneau Problèmes, avec la raison et la version à créer.
  - L'historique lu est borné : les 500 derniers commits qui touchent un workflow, et 50 par fichier. Au-delà, la comparaison part du plus ancien lu.
  - « Créer la version N », dans le panneau Problèmes de l'accueil de l'éditeur, lit le fichier au commit le plus récent de la version encore compatible avec son début (le problème porte ce commit, `since`) : un run démarré après une étape ajoutée à la fin la fait aussi. Il écrit en brouillons le fichier gardé, le workflow à la version suivante et le module ; on les commite depuis Changements.
- **14 décembre 2026 : « Retirer ».**
  - L'accueil de l'éditeur lit, pour chaque version gardée de la branche, les runs pas finis de cette version dans chaque environnement du projet (révision 14, `versions.unfinished`).
  - Quand aucun n'en a, le panneau Problèmes dit « … peut être retiré », avec « Retirer » : la suppression du fichier, avec ce qui le déclare dans le module, part en brouillon après confirmation, comme « Supprimer » dans l'explorateur.
  - Un environnement sans API n'est pas lu et ne compte pas. Un environnement qui ne répond pas, ou d'une révision plus ancienne, suspend la proposition, et le panneau dit lequel.
- **14 décembre 2026 : restaurer le code d'une version depuis un commit.**
  - La page d'un run bloqué propose « Restaurer le code de la vN ». L'exécuteur cherche la version dans la branche que suit l'environnement, sinon dans le commit le plus récent de son historique qui la déclare (les 2 000 derniers commits ; un fichier supprimé est lu dans le parent du commit qui l'a supprimé).
  - Trouvée dans un commit, elle est écrite en brouillons comme « Créer la version N » : le fichier gardé `<slug>.v<N>.workflow.ts`, sa classe renommée (sauf si c'était déjà le fichier gardé, retiré depuis), et le module qui la déclare de nouveau. Le run repart une fois ce code commité et déployé.
  - Déjà dans la branche : la page le dit, et qu'il reste à la déployer. Aucun commit ne l'a : la page propose d'annuler le run. Sur une branche protégée, rien n'est écrit : la page le dit.
- **14 décembre 2026 : « v4 · abc1234 ».**
  - L'exécuteur lit, dans l'historique du fichier d'un workflow sur une branche, quand chaque version a commencé : le plus ancien commit, en remontant les premiers parents, où le fichier a ce `version`, avec sa date. Il dit aussi pourquoi : les changements cassants depuis le dernier code de la version d'avant. L'historique lu est celui de l'index : 50 commits par fichier.
  - La page d'un workflow durable dit « v4 · abc1234 » sous son nom, sur la branche que déploie l'environnement (sa branche par défaut s'il n'en nomme pas). L'onglet Versions gagne « Pourquoi » et « Commit », avec sa date.
  - Sans dépôt dans l'outil, ou si la branche n'a pas ce workflow, la page garde le numéro seul.
- **14 décembre 2026 : l'ancienne version d'un run, et l'aide.**
  - La page d'un run d'une version plus ancienne que la courante dit « v3 · ancienne version : ce run garde le code avec lequel il a démarré », avec la version courante (« a gardé » une fois fini).
  - Une page d'aide, « Comment marchent les versions » (`/help/versions`), est la première de la console. L'onglet Versions, la fenêtre de commit (dans un nouvel onglet) et cette ligne y mènent.
- **14 décembre 2026 : une seule clé par environnement.**
  - `environments` gagne `admin_key`, `key_set_at` et `key_urls`. La clé est scellée pour l'environnement et les adresses de ses API : elle ne part que vers elles. Ajouter une API ou changer une adresse redemande la clé ; retirer une API la scelle de nouveau pour celles qui restent.
  - La migration ne déplace aucune donnée : le SQL ne peut pas sceller de nouveau, le secret n'est que dans l'API. Au premier usage d'un environnement, l'API garde la plus récente des clés de ses API qui s'ouvrent encore (le choix du propriétaire, 14 décembre 2026), pour les adresses dont la clé propre s'ouvre. Une migration à part (`20261214174251_outgoing_arachne`, accord du propriétaire du 14 décembre 2026) a ensuite retiré les colonnes des déploiements, et cette reprise avec elles : la clé d'un environnement pas encore repris est à redonner.
  - Dev fait une clé pour toutes ses API. Le formulaire d'un environnement a un seul champ de clé, au-dessus des adresses de ses API ; le contrat ne prend plus de clé à côté d'une adresse.
- **15 décembre 2026 : le rattrapage bloque lui-même les runs d'une version absente.**
  - Un run n'était bloqué que si un réveil l'amenait à un worker. Or aucun réveil ne part pour une version que personne n'a : il restait « en sommeil » ou « attend un événement » pour toujours (test du 15 décembre, K26).
  - Chaque passe du rattrapage bloque maintenant les runs dus depuis 30 s dont aucun processus en marche ne garde la version. Ces 30 s laissent une application redémarrer sans que ses runs passent par « bloqué » à chaque déploiement.
