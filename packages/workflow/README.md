# @repo/workflow

Moteur d'exécution durable des workflows : voir `docs/nocode/conception.md`. Réservé à Node.

- `src/tables/` : les six tables du schéma Postgres `wf`, une par fichier. `@repo/db` les exporte
  pour drizzle-kit : leurs migrations sont dans `packages/db/migrations`, avec celles de l'app
  (ADR 0005). Ce package ne dépend pas de `@repo/db`, qui dépend de lui.
- Les noms exportés portent le préfixe `wf` (`wfRuns`, `wfSteps`…), pour laisser libres aux
  tables du projet des noms comme `events` ou `steps`.

## Utilisation

```ts
const orderPaid = defineEvent("order.paid", z.object({ orderId: z.int() }));

const shipOrder = defineWorkflow({
  slug: "ship-order",
  trigger: { type: "event", event: "order.paid" },
  input: orderPaid.schema,
  run: async (ctx, input) => {
    const label = await ctx.step("label", ({ idempotencyKey }) => print(input, idempotencyKey), {
      attempts: 3,
      backoff: "1s",
    });
    await ctx.sleep("cool-down", "1h");
    return ctx.waitFor("delivered", "order.delivered", { timeout: "7d" });
  },
});

const engine = createEngine({ db, connection, workflows: [shipOrder], events: [orderPaid] });
await engine.sync();
await engine.start();
```

`db` vient de `createDb` de `@repo/db`, `connection` de `createConnection` de `@repo/queue`. Le
moteur ne les ferme pas : après `engine.stop()`, c'est à l'appelant de le faire. `start` lance par
défaut le worker, le dispatcher et la tâche de rattrapage ; chaque rôle peut tourner seul, et
plusieurs processus peuvent les faire tourner en même temps.

## Modules

- `runner.ts` : le rejeu, le `ctx` durable, le bail et les checkpoints.
- `store.ts` : tout le SQL. Chaque décision temporelle y compare à l'horloge de Postgres.
- `dispatcher.ts` : l'outbox, réveillée par `LISTEN`/`NOTIFY` et par un balayage de secours.
- `wake.ts` : la file BullMQ, qui ne porte qu'un identifiant de run.
- `codec.ts` : ce que devient une valeur dans le journal.
- `faults.ts` : les points d'interruption des tests. Sans `faults`, le moteur n'y passe pas.

## Tests

`src/torture/` contient les tests de torture de la section 4.6, contre un vrai Postgres et un vrai
Valkey. Ils vident le schéma `wf` de la base `_test` et la base logique de `VALKEY_URL`, qui ne doit
donc pas être la 0 : ils refusent de démarrer sinon. `WF_TEST_LOGS=1` affiche les journaux du moteur.

Une app bundlée par Rspack déclare aussi les dépendances externes de ce package (voir
`docs/decisions/0004-dependances-des-apps-bundlees.md`).
