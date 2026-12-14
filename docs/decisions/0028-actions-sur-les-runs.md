# 0028. Les actions sur les runs

Date : 12 décembre 2026. Statut : accepté le 12 décembre 2026. Le propriétaire a choisi les actions
sur les runs comme suite du Monitoring (« Actions sur les runs »). Il a ensuite tranché les deux
points que la conception laissait ouverts :

- une étape en cours au moment d'une pause ou d'une annulation : « Elle finit, puis arrêt » ;
- les garde-fous de Staging et de Production : « Confirmation nommée ».

Ajoute la révision 10 de l'API d'administration.

## Contexte

La conception (section 7, phase 3, étape 3 ; lot 4 de la console) prévoit ces actions :

- annuler un run ;
- le mettre en pause, puis le reprendre ;
- réessayer un run échoué depuis l'étape en échec ;
- le relancer avec la même entrée ;
- activer et couper un workflow.

Elle en fixe déjà trois règles :

- annuler ne défait rien ;
- une pause prend le statut `paused`, sans migration ;
- un run en cours s'arrête à sa prochaine étape, puisque chaque écriture d'un worker vérifie son
  bail et le statut `running`.

Cette dernière règle a un coût. L'écriture d'une étape qui a déjà agi (un e-mail envoyé, une
commande passée chez un transporteur) serait refusée. L'étape recommencerait à la reprise, et
l'e-mail partirait deux fois.

Ce qui existe déjà dans le moteur :

- **Le mode test met un run en pause** à un point d'arrêt (ADR 0019, révision 5) : le run passe à
  `paused` avant l'étape, que `resume` laisse ensuite passer.
- **Un run se rejoue** à chaque réveil. Les étapes faites sont relues, pas refaites. Un sommeil
  reprend jusqu'à son heure. Une attente cherche d'abord l'émission qu'elle attend parmi celles venues
  depuis le début du run.
- **`wf.workflows.enabled`** existe. Un workflow coupé ne prend plus de run d'une émission, et
  `engine.trigger` le refuse. Rien ne le change encore.
- **Le mode test relance un run avec la même entrée** (`POST /admin/v1/test/runs`), en
  développement seulement.

## Décision

### Une étape en cours finit, puis le run s'arrête

Mettre en pause ou annuler un run qui s'exécute lui donne tout de suite son statut, `paused` ou
`cancelled`. Le worker garde son bail jusqu'au bout de l'étape en cours, dont le résultat
s'enregistre comme d'habitude. Avant la suivante (une étape, un sommeil, une attente), il voit le
statut, rend le bail et s'arrête. Il n'y a ni nouveau statut ni migration. La garde du worker
vérifie toujours son bail, et accepte désormais `paused` et `cancelled` en plus de `running`.

- **La console le montre.** Tant qu'un run en pause ou annulé garde un bail encore valable, elle
  écrit « Son étape en cours finit d'abord » (`leaseOwner` et `leaseUntil` du run, qu'elle lit déjà).
- **Reprendre avant la fin de l'étape** remet le run à `running`, et rien ne s'arrête. Le relancer
  à ce moment-là, avec un second worker, ferait faire l'étape deux fois.
- **Un run qui finit pendant ce temps finit.** Si l'étape en cours était sa dernière, il passe à
  `completed` ou à `failed`, quelle que soit la demande.
- **Si le worker meurt**, le run reste en pause ou annulé. À la reprise, l'étape interrompue
  recommence, comme après un crash.
- **Une émission hors d'une étape**, entre l'étape en cours et la suivante, part quand même : ce
  n'est pas une étape.

### Annuler

- Un run qui attend son tour, dort, attend une émission ou est en pause passe à `cancelled`, avec
  sa date de fin.
- Un run qui s'exécute s'arrête comme ci-dessus.
- Rien n'est défait. Les compensations (`undo`, `rollbackOnFailure`) ne tournent pas, même si
  l'annulation arrive pendant un retour arrière.

### Mettre en pause et reprendre

- Un run qui attend son tour, dort ou attend une émission passe à `paused`, sans heure de réveil.
- Le reprendre le rend dû tout de suite, et il se rejoue :
  - un sommeil reprend jusqu'à son heure ;
  - une attente trouve l'émission venue pendant la pause, si elle est arrivée avant son délai, et
    attend encore sinon ;
  - une attente dont le délai a passé pendant la pause finit comme hors délai.
- Un run arrêté à un point d'arrêt du mode test se reprend comme le mode test le ferait : il passe
  ce point d'arrêt.

### Réessayer un run échoué

- Seulement un run `failed` dont l'API a encore le code de sa version. Sinon c'est un refus, qui
  dit de le relancer.
- L'étape en échec est effacée et recommence avec toutes ses tentatives. Le run repasse à
  `pending`, sans erreur ni date de fin. Ses étapes réussies sont relues, pas refaites.
- **Refusé s'il a déjà traité son échec** : une compensation a tourné, ou chaque étape en échec
  avait autour d'elle un `catch` ou un `finally` qui a fait une étape. Leurs effets ont eu lieu :
  refaire l'étape après une compensation laisserait les données à moitié défaites. Le refus dit de
  le relancer avec la même entrée.
- **Une étape qu'un `catch` a traitée plus tôt** dans le run reste comme elle est : la refaire
  changerait le chemin qu'il a pris. Seule l'étape en échec que rien n'a traitée recommence.

### Relancer avec la même entrée

- Un nouveau run du workflow, à sa version courante, avec l'entrée du run d'origine. Celui-ci ne
  change pas.
- Refusé si le workflow est coupé, ou si l'application ne le lance plus en arrière-plan.
- Une entrée que la version courante refuse donne un 400, avec ce que dit son schéma.

### Couper et réactiver un workflow

- Un workflow coupé ne lance plus de run :
  - ni sur une émission ;
  - ni par `engine.trigger`, qui le refuse déjà.
- Les émissions venues pendant la coupure ne lancent rien, même une fois le workflow réactivé. Il
  n'y a pas de rattrapage.
- Les runs déjà lancés continuent. On les met en pause ou on les annule un par un.
- **Un workflow de route ne se coupe pas** : il ne tourne que dans la requête, et ne lit pas
  `enabled`. Le couper est refusé (409) ; c'est sa route qu'on retire.

### Les garde-fous

- **Dans la console**, sur Staging et Production (les environnements protégés) : toute action
  ouvre une fenêtre, qui demande de taper le nom de l'environnement avant de confirmer.
- **Sur Local et Dev** : annuler et couper demandent une confirmation simple. Mettre en pause,
  reprendre, réessayer et réactiver se font d'un clic. Relancer demande aussi une confirmation
  simple depuis la révision du 14 décembre 2026.
- **L'API d'administration** les sert partout, derrière sa clé. Il n'y a pas de variable pour les
  fermer, comme `ADMIN_DATA_WRITES` ferme l'écriture des données.

### Révision 10 de l'API d'administration

La révision 10 s'appelle `actions` dans `features`. Ses routes :

- `POST /admin/v1/runs/{id}/cancel`, `…/pause`, `…/resume` et `…/retry` répondent l'état du run
  après l'action : `{ id, status, stopping }`. `stopping` est vrai tant que son étape en cours finit.
- `POST /admin/v1/runs/{id}/relaunch` répond `201 { id }`, l'id du nouveau run.
- `PUT /admin/v1/workflows/{slug}/enabled`, avec `{ enabled }`, répond `{ slug, enabled }`.

Les réponses aux cas particuliers :

- **Une action déjà faite** (annuler un run annulé, mettre en pause un run en pause) ne change rien
  et répond 200.
- **Une action qui ne s'applique pas** donne un 409 qui dit pourquoi. Par exemple : mettre en pause
  un run fini, reprendre un run qui n'est pas en pause, réessayer un run qui n'a pas échoué.
- **Un run d'un workflow qu'une autre application exécute** donne un 404, comme dans le mode test.

### Qui reçoit l'action

- **L'API dont le code a le workflow du run**, comme pour le mode test. Ses workers prennent le run
  et sa file le réveille. La console la choisit d'après les workflows que décrit chaque application.
- **Dev, Staging et Production** : l'outil relaie l'action vers cette API. Chaque écriture part une
  seule fois.
- **Local** : le navigateur l'envoie lui-même, comme ses autres écritures.

## Conséquences

- La règle de la conception « chaque écriture d'un worker vérifie son bail et le statut `running` »
  devient : il vérifie son bail, et le statut ne l'arrête qu'avant l'étape suivante.
- Pendant qu'il finit son étape, un run peut être `paused` ou `cancelled` en gardant un bail. La
  tâche de rattrapage ne reprend que les baux expirés des runs `running`. Un run en pause ou annulé
  dont le worker est mort n'a donc besoin de personne.
- `ExecutionOutcome` gagne `stopped` : le run s'est arrêté à la demande, et son bail est rendu.
- Les projets générés avant la révision 10 n'ont pas ces routes. La console n'y montre pas les
  actions, et dit de régénérer le projet.

## Révision du 14 décembre 2026 : une relance garde son run d'origine

Le test de jardinage du 13 décembre (J38) a montré deux défauts de « Relancer avec la même entrée ».
Le nouveau run disait « Déclenché par : un appel », et le run d'origine ne disait pas qu'il avait été
relancé. La relance partait aussi d'un clic, alors qu'elle refait tous les effets du run : un e-mail,
un paiement. Le propriétaire a accepté la correction proposée (« Oui, continue »).

- **Le moteur garde le run d'origine** dans `wf.runs.relaunch_of`, avec `on delete set null`. Une
  relance d'une relance désigne le run d'où elle part, pas le premier de la lignée.
- **La révision 17 de l'API d'administration** (`runs.relaunch`) donne dans `runs/:id` le run
  d'origine (`relaunchOf`) et les relances (`relaunches`) : identifiant, statut et création, les
  plus anciennes d'abord, 100 au plus.
- **La console** dit « relance de » et le run d'origine sous « Déclenché par », et liste les
  relances d'un run sous « Relances », chacune un lien.
- **Relancer demande une confirmation simple sur Local et Dev.** La console ne sait pas d'avance si
  un run a eu des effets, donc elle la demande à chaque relance. Le mode test relance toujours d'un
  clic : ses runs sont des essais.
