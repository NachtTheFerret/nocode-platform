# @repo/workflow

Ce package exécute des **workflows durables** : des suites d'étapes qui survivent aux crashs et aux
redémarrages. Si un worker meurt au milieu d'un workflow, un autre reprend là où il s'était arrêté,
sans refaire ce qui est déjà terminé.

Il fonctionne uniquement sous Node.

## Exemple

Ce workflow imprime une étiquette, attend une heure, puis attend la livraison de la commande
pendant 7 jours au maximum. Son code est ordinaire : l'étape est une méthode `@Step`, et le reste du
moteur s'importe.

```ts
import { defineEvent, defineWorkflow, sleep, Step, stepInfo, waitFor } from "@repo/workflow";

const orderPaid = defineEvent("order.paid", z.object({ orderId: z.int() }));
const orderDelivered = defineEvent("order.delivered", z.object({ orderId: z.int() }));

class ShipOrder {
  async run(input: z.output<typeof orderPaid.schema>) {
    await this.label(input.orderId);
    await sleep("1h", { key: "coolDown" });
    return waitFor(orderDelivered, { match: { orderId: input.orderId }, timeout: "7d" });
  }

  @Step({ attempts: 3, backoff: "1s" })
  async label(orderId: number) {
    return print(orderId, stepInfo().idempotencyKey);
  }
}

const shipOrder = defineWorkflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
  // Le moteur donne d'abord son contexte : le code de la classe s'en passe.
  run: (_ctx, input) => new ShipOrder().run(input),
});

const engine = createEngine({
  db, // createDb de @repo/db
  connection, // createConnection de @repo/queue
  workflows: [shipOrder],
  events: [orderPaid, orderDelivered],
});
await engine.sync();
await engine.start();
```

```mermaid
flowchart LR
  A(["Événement order.paid"]) --> B["Imprimer l'étiquette<br/>3 essais maximum"]
  B --> C["Pause d'une heure"]
  C --> D{"Livraison reçue<br/>sous 7 jours ?"}
  D -- oui --> E(["Rend le contenu de l'événement"])
  D -- non --> F(["Rend null"])
```

Pour lancer un workflow à la main : `engine.trigger("ship-order", input)`. Pour émettre un événement
depuis l'application : `engine.emit("order.paid", { orderId: 1 })`.

À l'arrêt, appelez `engine.stop()`, puis fermez vous-même `db` et `connection`.

## Écrire un workflow

`run(input)` est du code ordinaire, avec ses `if`, ses boucles et ses `try`. Ce qui a un effet va dans
une étape, que le moteur enregistre : au rejeu, une étape terminée rend son résultat sans s'exécuter
de nouveau.

| Primitive                                     | Effet                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| `@Step(réglages)`                             | La méthode est une étape, sous son nom                                               |
| `step(clé, fonction, réglages)`               | Une petite étape écrite sur place : `step("now", () => new Date())`                  |
| `sleep(durée, { key })`                       | Met le run en pause sans occuper de worker, sous la clé `sleep`                      |
| `waitFor(événement, { match, timeout, key })` | Attend un événement, sous la clé `wait:<événement>` ; typé par sa définition         |
| `emit(événement, contenu)`                    | Émet un événement : avec l'étape où il est, ou seul, une fois                        |
| `group(nom, fonction)`                        | Range les clés de ce qu'il contient sous son nom, et limite ce que `rollback` défait |
| `rollback({ scope })`                         | Dans un `catch` : défait les étapes du `group` le plus proche, ou du run             |
| `stepInfo()`                                  | Dans une étape : sa clé d'idempotence et le numéro de l'essai                        |
| `@WorkflowFunction({ slug })`                 | Une classe partagée par des workflows : ses étapes sont sous son slug                |
| `stepAwareDb(db)`                             | La base qui écrit dans la transaction de l'étape transactionnelle en cours           |

Les durées s'écrivent `300ms`, `5s`, `10m`, `2h` ou `7d`, et vont jusqu'à `36500d` (cent ans) :
Postgres ne sait pas ajouter beaucoup plus à une date. Le délai entre deux essais, qui double à
chaque fois, s'arrête là aussi.

Réglages de `@Step` :

- `attempts` : nombre d'essais, 1 par défaut.
- `backoff` : délai avant le deuxième essai, 1 s par défaut. Il double à chaque essai suivant.
- `transactional` : exécute l'étape dans une transaction (voir la règle 3).
- `onFailure` : que faire quand tous les essais ont échoué. Par défaut, l'erreur remonte dans le
  workflow ; `{ action: "skip", value }` continue avec `value`.
- `undo` : le nom de la méthode qui la défait, appelée avec le résultat de l'étape, puis ses
  arguments.
- `key` : la clé de l'étape, son nom par défaut ; une fonction des arguments en donne une par appel.
- `input` : ce que le journal montre de ce sur quoi elle travaille (`steps.input`). Ce sont ses
  arguments par défaut, les clés qui nomment un secret masquées (`token`, `password`, `secret`,
  `apiKey`, `authorization`, `cookie`), une adresse sans sa query, son fragment ni ses identifiants ;
  une fonction des arguments choisit, `false` ne montre rien. Le moteur ne fait que l'afficher : si
  elle échoue, ou si le résultat est trop gros, l'étape continue. Ce qui est montré reste en base.

`step` prend `attempts`, `backoff`, `transactional` et `onFailure` ; une étape qui se défait est une
méthode `@Step`, avec `undo`.

Réglages de `waitFor` :

- `timeout` : délai maximum, obligatoire.
- `match` : ce que le contenu de l'événement doit contenir, par exemple `{ orderId: 1 }`. Chaque
  valeur de `match` doit être définie, à toute profondeur : sinon le run échoue, car une clé à
  `undefined` laisserait passer n'importe quel contenu.
- `key` : sa clé, `wait:<événement>` par défaut.

Hors d'un run, ou appelée depuis une étape, une méthode `@Step` est une méthode ordinaire : elle se
teste comme telle.

## Dans l'API Nest

Chaque application branche son moteur dans `apps/<id>/src/workflows` : elle le démarre après les
migrations et l'arrête proprement. Un workflow y est une classe décorée `@Workflow`, que son module
déclare dans ses `providers`, et un module déclare ses événements avec
`WorkflowsModule.forFeature({ events })`. Le moteur les découvre au démarrage. Un contrôleur lance
un workflow dans la requête avec le service `Workflows` : `this.workflows.run(MyWorkflow, input)`.

La classe implémente `run(input)`, son code, dont les étapes sont des méthodes `@Step`. Elle reçoit
ce dont elle a besoin par injection, dont `WORKFLOW_DB` : `stepAwareDb(db)`, la base qui suit
l'étape en cours.

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrderWorkflow implements WorkflowRun<z.output<typeof orderPaid.schema>> {
  constructor(
    @Inject(Carrier) private readonly carrier: Carrier,
    @Inject(WORKFLOW_DB) private readonly db: Db,
  ) {}

  async run(input: z.output<typeof orderPaid.schema>) {
    const label = await this.label(input.orderId);
    await this.shipped(input.orderId, label.tracking);
  }

  @Step({ attempts: 3 })
  async label(orderId: number) {
    return this.carrier.label(orderId, stepInfo().idempotencyKey);
  }

  @Step({ transactional: true })
  async shipped(orderId: number, tracking: string) {
    await this.db.update(orders).set({ tracking }).where(eq(orders.id, orderId));
  }
}
```

Un même workflow s'exécute de deux façons :

|                       | Durable (`engine.trigger`, un événement) | Dans la requête (`workflows.run`, `engine.runSync`) |
| --------------------- | ---------------------------------------- | --------------------------------------------------- |
| Enregistré dans `wf`  | Oui, chaque étape                        | Non                                                 |
| Si le processus meurt | Le run reprend                           | Il s'arrête là, un `undo` en cours est perdu        |
| `sleep` et `waitFor`  | Oui                                      | Refusés : une requête ne peut pas attendre          |
| Résultat              | Dans le run                              | Rendu à l'appelant                                  |

```ts
@Post("orders")
createOrder(@Body({ schema: createOrderInput }) body: CreateOrderInput) {
  return this.workflows.run(CreateOrderWorkflow, body);
}
```

Pour refuser une requête, lancez `new WorkflowError(404, "Produit inconnu")` : l'API répond avec ce
statut et ce message.

Réglages de `@Workflow`, en plus de son déclencheur et de son entrée :

- `version` : monte quand un changement casserait les runs en cours.
- `rollbackOnFailure` : `false` pour qu'un run en échec ne défasse rien.
- `oneAtATime` : un seul run à la fois, voir [l'exemple](#nexécuter-quun-run-à-la-fois).

## Plusieurs applications

Les applications du projet partagent la base, et chacune crée son moteur avec son nom
(`app: "shipping"`). Ses runs se réveillent par sa propre file (`wf-wake-shipping`), et son moteur
ne prend que les runs de ses workflows : une application n'exécute jamais le code d'une autre.

Un événement émis par une application démarre les workflows abonnés des autres, et débloque leurs
attentes. Le dispatcher qui le distribue, quelle que soit son application, crée tous les runs et
réveille ceux de la sienne ; la tâche de rattrapage des autres réveille les leurs dans la seconde.
Chaque application déclare les événements qu'elle émet, qu'elle attend ou qui démarrent ses
workflows, même ceux d'une autre. Un slug de workflow est unique dans tout le projet : le moteur
reconnaît les runs de son application à leur slug et à leur version. Un run d'une version dont
aucune application n'a plus le code n'est réveillé par personne : il ne prend pas la place des
autres dans le rattrapage.

## Exemples

### Réessayer une étape qui échoue

```ts
@Step({ attempts: 3, backoff: "1s" })
async charge(amount: number) {
  return bank.charge(amount, stepInfo().idempotencyKey);
}
```

```mermaid
flowchart LR
  E1["Essai 1"] -- échec --> W1["Attend 1 s"] --> E2["Essai 2"] -- échec --> W2["Attend 2 s"] --> E3["Essai 3"]
  E1 -- réussite --> S(["Étape suivante"])
  E2 -- réussite --> S
  E3 -- réussite --> S
  E3 -- échec --> F(["L'erreur remonte dans le workflow"])
```

Pendant l'attente, aucun worker n'est occupé. Après le dernier échec, le workflow peut attraper
l'erreur avec `try`/`catch` ; sinon, le run échoue.

### Attendre un événement

```ts
// Dans le workflow
const delivery = await waitFor(orderDelivered, {
  match: { orderId: input.orderId },
  timeout: "7d",
});
if (delivery === null) {
  await this.alert(input.orderId);
}

// Ailleurs, dans l'application
await engine.emit("order.delivered", { orderId: 42 });
```

```mermaid
sequenceDiagram
  participant W as Worker
  participant P as Postgres
  participant D as Dispatcher
  participant A as Application
  W->>P: Enregistre l'attente et rend le run
  Note over W: Plus rien en mémoire
  A->>P: engine.emit("order.delivered")
  P-->>D: Signale un nouvel événement
  D->>P: Débloque l'attente
  D->>W: Réveille le run, via Valkey
  W->>P: Reprend le run
  Note over W: waitFor rend le contenu de l'événement
```

### Répéter une étape dans une boucle

Un `group` par tour range les clés de ce tour sous son nom.

```ts
for (const [index, user] of input.users.entries()) {
  await group(`notify[${index}]`, () => this.sendMail(user));
}
```

Après un crash au troisième tour, les deux premiers ne sont pas refaits :

```mermaid
flowchart LR
  A["notify[0].sendMail<br/>déjà fait"] --> B["notify[1].sendMail<br/>déjà fait"] --> C["notify[2].sendMail<br/>reprend ici"]
```

Sans `group`, la clé qui revient est numérotée (`sendMail`, `sendMail#2`) : le journal dit moins
quel tour c'était.

### Écrire en base une seule fois

```ts
// this.db vaut stepAwareDb(db) : la base qui suit l'étape en cours.
@Step({ transactional: true })
async recordPayment(orderId: number) {
  await this.db.insert(payments).values({ orderId });
  await emit(paymentRecorded, { orderId });
}
```

```mermaid
flowchart LR
  subgraph T["Une seule transaction"]
    A["Écriture en base"] --> B["Événement émis"] --> C["Résultat de l'étape"]
  end
  T --> D{"Validée ?"}
  D -- oui --> E(["Tout est enregistré"])
  D -- non --> F(["Rien n'est enregistré,<br/>l'étape recommence"])
```

Dans une étape transactionnelle, `stepAwareDb(db)` écrit dans la transaction de l'étape, avec ses
émissions ; ailleurs, c'est la base elle-même.

### N'exécuter qu'un run à la fois

Un workflow qui lit (« ce matériel est-il libre ? »), décide, puis écrit se trompe quand deux
runs le font ensemble : les deux le trouvent libre. Une transaction n'y change rien, les deux lisent
avant que l'autre ait écrit.

```ts
@Workflow({
  slug: "book-equipment",
  trigger: { type: "http" },
  input: z.object({ equipmentId: z.string(), from: z.iso.date(), to: z.iso.date() }),
  oneAtATime: "equipmentId",
})
```

- `"equipmentId"`, ou `"order.id"` pour un champ dans un autre : un run à la fois pour chaque valeur
  de ce champ de l'entrée. `true` : un run à la fois pour tout le workflow.
- Un run garde son tour jusqu'à sa fin, ses pauses (`sleep`) et ses attentes (`waitFor`) comprises.
  Les suivants passent dans l'ordre de leur création.
- Les runs dont l'entrée n'a pas ce champ passent l'un après l'autre, eux aussi.
- La file est celle d'un workflow : deux workflows qui écrivent la même table ne s'attendent pas.
- Dans la requête, la demande attend son tour. Après 30 secondes, elle est refusée : 409, « Une autre
  demande est déjà en cours : réessayez dans un instant. »

Une contrainte de la table (`unique`) reste plus sûre quand elle suffit à dire la règle.

## Gérer les échecs

Tout est optionnel. Sans réglage, une étape en échec arrête le run, et rien n'est défait.

`onFailure` et `undo` ne répondent pas à la même question : `onFailure` dit quoi faire de l'étape qui
vient d'échouer, `undo` dit comment défaire une étape qui a réussi.

### Ignorer une étape qui échoue

```ts
@Step({ attempts: 3, onFailure: { action: "skip", value: null } })
async mail(user: User) {
  return sendMail(user);
}
```

Après ses essais, l'étape prend le statut `skipped` et le workflow continue avec `null`.

### Défaire ce qui a réussi

```ts
@Step({ undo: "refund" })
async charge(amount: number) {
  return bank.charge(amount, stepInfo().idempotencyKey);
}

// Appelée avec ce que charge a rendu, puis ses arguments.
@Step({ attempts: 5 })
async refund(charge: Charge) {
  return bank.refund(charge.id, stepInfo().idempotencyKey);
}
```

```mermaid
flowchart LR
  A["charge<br/>réussit"] --> B["stock<br/>réussit"] --> C["ship<br/>échoue"]
  C --> D["Défait stock"] --> E["Défait charge"] --> F(["Le run échoue"])
```

- Seules les étapes terminées sont défaites, de la plus récente à la plus ancienne.
- Un crash ne défait rien : le run reprend simplement.
- Un `undo` qui échoue n'arrête pas les suivants. Il reste visible dans le journal, sous la clé
  `undo:<clé de l'étape>`.
- Un `undo` peut s'exécuter plusieurs fois : son effet doit être idempotent.
- La méthode d'un `undo` peut aussi être une méthode ordinaire, qui appelle des étapes.
- Les étapes d'un `undo` ne sont jamais défaites : un `undo` donné à l'une d'elles ne s'exécute pas.
- Avec `rollbackOnFailure: false` dans `defineWorkflow`, un run en échec ne défait rien.

### Choisir quoi faire avec `try`, `catch` et `finally`

```ts
await group("shipping", async () => {
  try {
    await this.reserve(order);
    await this.ship(order);
  } catch {
    await rollback();
    await emit(shippingFailed, { orderId: order.id });
  } finally {
    await this.report(order);
  }
});
```

```mermaid
flowchart TD
  S["try"] -- réussit --> F["finally"]
  S -- échoue --> C["catch"]
  C --> F
  F --> N(["Suite du workflow"])
```

- Ce sont le `try`, le `catch` et le `finally` de JavaScript. Si `catch` attrape l'échec, le run
  continue et rien n'est défait automatiquement.
- `finally` ne s'exécute jamais lors d'une mise en pause ou d'un crash. Il passe avant le rollback
  automatique du run. S'il échoue, son erreur remplace la précédente.
- `rollback()` défait les étapes du `group` le plus proche, ici `shipping.reserve` et
  `shipping.ship` ; `rollback({ scope: "run" })` défait celles de tout le run. Il ne s'utilise que
  dans un `catch`.
- Un `return` dans la fonction d'un `group` donne sa valeur au `group` : le run continue après lui.

## Les règles à respecter

1. **Tout effet va dans une étape.** À chaque reprise, `run` repart du début. Les étapes déjà
   terminées rendent leur résultat mémorisé, mais le code hors étape est réexécuté. Un appel externe,
   une écriture, une date ou un nombre aléatoire doivent donc être dans une étape : une méthode
   `@Step`, ou `step("now", () => new Date())`.
2. **Une clé qui revient au même endroit est numérotée** : `log`, `log#2`. Dans une boucle, un
   `group` par tour donne des clés plus parlantes. Une clé tirée des arguments n'est pas numérotée,
   et doit être unique : sinon, le run échoue.
3. **Une étape peut s'exécuter plusieurs fois**, si un crash survient juste après son effet.
   - Pour un service externe, transmettez-lui `stepInfo().idempotencyKey`, qui reste la même à
     chaque essai ; `httpRequest` le fait seul.
   - Pour une écriture en base, utilisez `transactional: true` et écrivez avec `stepAwareDb(db)` :
     l'écriture et l'enregistrement de l'étape partent ensemble, donc une seule fois.
4. **Une étape à la fois.** Une étape appelée sans `await`, ou dans un `Promise.all`, fait échouer le
   run.
5. **Pas de `step`, `sleep`, `waitFor`, `group` ou `rollback` dans une étape.** Une erreur du moteur
   fait échouer le run, même attrapée : une clé en double, une étape dans une étape, deux étapes à
   la fois.
6. **Pas d'état sur `this`** : une classe de workflow sert à tous ses runs.
7. **`try`, `catch` et `finally` sont ceux de JavaScript.** Une pause ne passe ni par `catch` ni par
   `finally` : `finally` ne s'exécute qu'à la vraie fin du bloc.
8. **Déclarez chaque événement** dans `events`. Sinon, le run échoue en arrivant à cet appel ; pour
   l'événement qui démarre un workflow, c'est `createEngine` qui refuse.
9. **Une étape rend des valeurs simples** : du JSON, `Date`, `BigInt` ou `undefined`, 256 Kio au
   maximum par défaut.

`waitFor` voit aussi les événements arrivés depuis le début du run, même avant d'atteindre l'attente.
Un événement ne débloque qu'une seule attente par run.

## Comment ça marche

Postgres garde tout l'état. Valkey (via BullMQ) ne sert qu'à réveiller les workers : s'il est vidé,
rien n'est perdu.

```mermaid
flowchart TD
  App["Application"] -- "lance un run, émet un événement" --> PG[("Postgres<br/>tout l'état")]
  Dispatcher["Dispatcher"] -- "distribue les événements" --> PG
  Rattrapage["Tâche de rattrapage"] -- "cherche ce qui doit repartir" --> PG
  Dispatcher -- "réveil" --> V[("Valkey<br/>les réveils seulement")]
  Rattrapage -- "réveil" --> V
  V -- "réveil" --> Worker["Worker"]
  Worker -- "lit et enregistre chaque étape" --> PG
```

`engine.start()` lance trois rôles. Chacun peut tourner seul, et plusieurs processus peuvent les
faire tourner en même temps.

- **Le worker** exécute les workflows. Il prend un run pour un temps limité (un _bail_) et le
  prolonge tant qu'il travaille. S'il meurt, le bail expire et un autre worker reprend le run.
- **Le dispatcher** distribue les événements émis : il crée les runs abonnés et débloque les attentes.
- **La tâche de rattrapage** vérifie chaque seconde dans Postgres ce qui doit repartir parmi les
  runs de son application : pauses terminées, délais dépassés, workers morts, réveils perdus.
  Quand un réveil n'a pas pu partir, le dispatcher n'en envoie plus d'autres jusqu'à sa prochaine
  passe : leurs runs restent dus dans Postgres, et le rattrapage les réveille.

Un workflow `oneAtATime` prend son tour avant son premier pas, dans `wf.turns` : une ligne par valeur,
au nom du run qui l'a. Un run dont ce n'est pas le tour est rendu `pending`, sans réveil : celui qui
finit réveille le suivant, et le rattrapage le fait à sa place s'il n'a pas pu. Une requête, qui n'a
pas de run, tient son tour pour un temps qu'elle prolonge : si son processus meurt, le suivant passe
au plus 15 secondes après.

Les délais et les baux suivent la seule horloge de Postgres, jamais celle du worker. Un réveil porte
l'heure à laquelle Postgres a rendu le run dû : si cette horloge recule ensuite, comme celle d'une
machine virtuelle que son hôte remet à l'heure (sous Docker Desktop par exemple), le worker prend
quand même le run, sans attendre le rattrapage. De même, ce qui est arrivé « depuis le début du
run » pour `waitFor` se juge par l'ordre dans lequel Postgres a enregistré les événements, pas par
leur heure.

Le code d'un workflow trouve son run par un `AsyncLocalStorage` : le runner le pose autour de
`run`, et chaque primitive y passe par le contexte du moteur, `ctx`, qui enregistre les étapes. Une
pause (`sleep`, ou `waitFor` qui attend) est une promesse qui ne se résout jamais : le runner rend le
run, et le reprendra du début à son réveil.

Voici ce qui se passe quand un worker meurt :

```mermaid
sequenceDiagram
  participant A as Worker A
  participant P as Postgres
  participant B as Worker B
  A->>P: Prend le run, avec un bail
  A->>P: Enregistre le résultat de l'étape 1
  Note over A: Crash pendant l'étape 2
  Note over P: Le bail expire
  B->>P: Reprend le run
  P-->>B: Rend le résultat de l'étape 1
  Note over B: L'étape 1 n'est pas refaite
  B->>P: Enregistre le résultat de l'étape 2
```

## Où trouver quoi

| Fichier dans `src/`  | Rôle                                                       |
| -------------------- | ---------------------------------------------------------- |
| `engine.ts`          | `createEngine`, le point d'entrée                          |
| `steps.ts`           | `@Step` et les primitives importées                        |
| `current.ts`         | Le run en cours, dans un `AsyncLocalStorage`               |
| `context.ts`         | Le contexte du moteur, `ctx`, que les primitives utilisent |
| `sync-context.ts`    | Le `ctx` d'un workflow lancé dans une requête              |
| `errors.ts`          | `WorkflowError`, un refus avec un statut                   |
| `registry.ts`        | `defineWorkflow` et `defineEvent`                          |
| `runner.ts`          | L'exécution et le rejeu d'un run                           |
| `store.ts`           | Toutes les requêtes SQL                                    |
| `turns.ts`           | Le tour d'un run, quand son workflow en fait un à la fois  |
| `dispatcher.ts`      | La distribution des événements                             |
| `wake.ts`            | La file de réveil BullMQ, une par application              |
| `runtime.ts`         | Les blocs, les appels HTTP, les réponses                   |
| `admin.ts`           | Les lectures de l'API d'administration                     |
| `background-loop.ts` | Les tâches qui tournent en fond                            |
| `codec.ts`           | La conversion des valeurs pour la base                     |
| `duration.ts`        | La conversion des durées                                   |
| `faults.ts`          | Les pannes simulées par les tests                          |
| `tables/`            | Les tables Postgres, dans le schéma `wf`                   |

Les tables s'importent depuis `@repo/workflow/tables`. Leurs migrations sont dans
`packages/db/migrations`.

`admin.ts` (`@repo/workflow/admin`) porte les lectures de l'API d'administration :
`createAdmin(db, { app })` donne les workflows et leurs runs par statut, le dernier échec de
chacun, les runs par pages, un run et ses étapes, une étape et ses valeurs, et l'état du moteur,
dont les réveils en retard de chaque workflow ; `meta` dit quelle application (`app.id`) répond. Elle ne lit que ce que le moteur écrit, sur
ses index, et rend les valeurs en JSON simple (`readable` : une date en ISO, un `bigint` en
chiffres), jamais dans l'encodage d'un rejeu. Les échecs des 24 h se comptent au moment de l'échec
(`finished_at`), sur un index partiel des seuls runs en échec : un run qui a dormi des jours a
commencé bien avant. Le dernier échec se lit au bout du même index. Les retards par workflow se
comptent sur l'index partiel des réveils, sans limite : un client les répartit entre les
applications, et les parts doivent faire le total. Les runs de tous les workflows se lisent par pages sur l'index
(`created_at desc`, `id desc`), qui donne leur ordre et la reprise de la page suivante.

`runtime.ts` (`@repo/workflow/runtime`) porte ce qu'utilisent les workflows et les blocs :
`defineBlock` pour un bloc custom, `httpRequest` pour un appel d'étape (avec sa clé d'idempotence),
`shownUrl` pour l'URL d'un appel dans le journal, sans sa query, `toResponse` pour une réponse JSON.
Un appel réussi sans corps rend `null` ; un appel refusé échoue avec son statut et le début de ce
que le service a répondu, ses 500 premiers caractères : la réponse n'est lue que jusque-là, puis
abandonnée, ce qui libère sa connexion ; une réponse de plusieurs mégaoctets, ou sans fin, ne reste
pas en mémoire, et l'appel échoue dès ces caractères reçus. Une réponse coupée en route montre tout
ce qui en est arrivé. La lecture s'arrête aussi à 2 004 octets, de quoi lire 501 caractères d'un
point de code chacun : une écriture dont les caractères en prennent plusieurs (le devanagari, les
émojis composés) en montre moins. Un appel réussi est lu jusqu'à 8 Mio : au-delà, la lecture
s'arrête, la connexion est libérée et l'appel échoue (`answered 200 with more than 8388608 bytes`) ;
une longueur annoncée (`content-length`) plus grande le fait échouer sans rien lire, sauf si la
réponse est compressée. Une réponse réussie coupée en route fait échouer l'appel.

Une app bundlée par Rspack doit aussi déclarer les dépendances externes de ce package.

## Pas encore fait

La purge des runs terminés et des anciens événements. Quand elle sera écrite, elle ne devra supprimer
que les événements déjà distribués et plus anciens que le plus ancien run non terminé. Sinon,
`waitFor` manquerait des événements sans aucune erreur.
