# 0016 — Workflows durables

- Date : 9 novembre 2026
- Statut : acceptée

## Contexte

Certains traitements durent longtemps ou enchaînent plusieurs effets : attendre un paiement,
réessayer un appel qui échoue, relancer un client trois jours plus tard. Une file de jobs ne suffit
pas : un job qui échoue recommence depuis le début, et rien ne retient où il en était.

On veut écrire ces traitements comme une simple fonction, et qu'ils survivent aux crashs et aux
redémarrages.

## Décision

Un moteur écrit pour le template, `@repo/workflow`, livré comme fonctionnalité optionnelle
`workflow` ([ADR 0012](0012-fonctionnalites-optionnelles.md)). Elle dépend de `queue`.

Le mode d'emploi est dans `packages/workflow/README.md`.

### Exécution

- **Rejeu avec mémorisation.** À chaque reprise, la fonction du workflow repart du début. Les
  étapes terminées rendent leur résultat stocké au lieu de s'exécuter à nouveau.
- **Postgres est la source de vérité.** BullMQ, sur Valkey, sert uniquement à réveiller les runs et
  ne porte aucun état. Si Valkey est vidé, la tâche de rattrapage reprend tout depuis Postgres.
- **Les clés d'étape sont des chemins** (`notify[3].send-mail`), grâce à un `ctx` propre à chaque
  tour de boucle et à chaque branche.

### Garanties

- **Au moins une fois** pour les effets externes : chaque étape reçoit une clé d'idempotence à
  transmettre aux appels externes.
- **Exactement une fois** pour les étapes en base : l'écriture, l'enregistrement de l'étape et les
  événements émis partent dans la même transaction.
- **Un bail par run**, prolongé tant que le worker travaille. Chaque écriture vérifie dans sa
  transaction que le bail est toujours détenu ; sinon, elle est abandonnée.
- **Une seule horloge.** Le bail, les réveils et les délais se comparent à `clock_timestamp()` côté
  Postgres, jamais à l'horloge du worker. `now()` ne convient pas : il reste figé au début de la
  transaction, qui peut être plus vieille qu'un bail pour une étape longue.

### Événements

`waitFor` voit aussi les événements arrivés depuis le début du run, et chaque événement ne débloque
qu'une seule attente par run. Le dispatcher crée les runs abonnés, débloque les attentes et marque
l'événement comme distribué dans une même transaction. Il est réveillé par `LISTEN`/`NOTIFY`, avec
un balayage périodique de secours, car une notification peut se perdre.

### Les tables

Les six tables, dans le schéma Postgres `wf`, vivent avec le moteur (`packages/workflow/src/tables`)
et non dans `packages/db/src/tables`. `@repo/db` les exporte pour drizzle-kit : elles partagent les
migrations du projet, et `@repo/db` dépend du moteur, jamais l'inverse. Le manifeste le signale
(`ownsTables`), pour que `pnpm features delete workflow` demande confirmation avant de les supprimer.

### Gestion des échecs

Tout est optionnel : sans réglage, une étape en échec définitif arrête le run, et rien n'est défait.

- `onFailure` dit quoi faire d'une étape qui vient d'échouer : arrêter, ou continuer avec une valeur
  de repli, mémorisée, sous le statut `skipped`.
- `undo` dit comment défaire une étape qui a réussi. Les `undo` sont des étapes mémorisées : un crash
  au milieu d'un rollback reprend sans rien défaire deux fois. Un `undo` en échec n'arrête pas les
  suivants, et reste visible dans le journal.
- `ctx.try` apporte `catch` et `finally`, et `ctx.rollback` s'utilise dans un `catch`.

Un `try`/`finally` JavaScript ne convient pas : l'arrêt interne d'une pause le traverserait, et
`finally` s'exécuterait à chaque `sleep`. `ctx.try` distingue une pause d'un échec. Un crash ne
déclenche jamais de rollback : le run reprend.

### Dans l'API

Le même code tourne de deux façons. Déclenché par un événement ou par `engine.trigger`, il est
durable. Lancé par `engine.runSync`, il s'exécute dans la requête, sans rien enregistrer :
`sleep` et `waitFor` y sont refusés, et un `undo` en cours est perdu si le processus meurt.
`WorkflowError` porte le statut HTTP d'un refus.

`apps/api/src/workflows` fournit le moteur à l'API. `main.ts` démarre ses rôles après les
migrations, et un filtre traduit `WorkflowError` en réponse HTTP. Les tests de l'API passent
après ceux du moteur, qui vident les tables `wf`.

### Hors périmètre

Branches parallèles, sous-workflows, limites de concurrence, annulation, gestionnaire d'erreurs, cron
(BullMQ le fait déjà), outillage de versioning et purge des runs terminés.

_Le 15 décembre 2026 : le moteur des projets générés exécute un run à la fois par valeur quand son
workflow le demande ([ADR 0031](0031-un-run-a-la-fois.md))._

## Options écartées

- **DBOS Transact.** Librairie mature, sur Postgres seul. Écartée pour garder la maîtrise du modèle
  de runs et de ce qu'on en montre.
- **TanStack Workflow.** API très proche, mais encore en v0.
- **Temporal, Hatchet, Restate, Inngest, Trigger.dev.** Ils exigent un serveur séparé, trop lourd
  pour chaque projet issu du template.

## Conséquences

- Le code d'un workflow situé hors des étapes est réexécuté à chaque reprise : tout effet, date ou
  nombre aléatoire doit être dans une étape.
- Une étape non transactionnelle peut s'exécuter plusieurs fois : ses appels externes doivent
  accepter la clé d'idempotence.
- Un run reste lié à la version de code qui l'a créé. Un worker qui n'a pas ce code le laisse à un
  autre : il faut garder le code d'une version tant qu'elle a des runs.
- Sans purge, les tables `steps` et `event_occurrences` grossissent indéfiniment.
- Les tests de torture tournent contre un vrai Postgres et un vrai Valkey, dont ils vident les
  données de test (`docs/plan-de-tests.md`).
