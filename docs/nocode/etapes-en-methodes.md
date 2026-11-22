# Écrire un workflow en code ordinaire : les étapes en méthodes

Analyse du 22 novembre 2026. C'est une proposition, pas encore une décision : elle prépare l'ADR 0023.
Elle ne remet en cause ni le moteur maison, ni Postgres comme source de vérité, ni BullMQ pour le seul
réveil, ni le schéma des tables (ADR 0016) : seule change la façon d'écrire un workflow.

## 1. La demande

Aujourd'hui, un workflow s'écrit avec `ctx` partout :

```ts
const order = await ctx.step(
  "reserve",
  async () => {
    for (const item of input.items) {
      const reserved = await ctx.db.update(productsTable); /* … */
      if (reserved.length === 0) throw new WorkflowError(409, "Not enough stock");
    }
    const [created] = await ctx.db.insert(ordersTable).values({/* … */}).returning();
    await ctx.emit("order.placed", { order_id: created.id, total_cents: total });
    return created;
  },
  { transactional: true },
);
```

Le souhait est de retirer `ctx`, `step` et le reste, d'écrire du code ordinaire, et que
l'organigramme se construise sur chaque expression.

## 2. Ce qu'on ne peut pas retirer

`ctx.step` n'est pas de la décoration : c'est ce qui rend un workflow durable. Le README du moteur
le dit dans ses règles ; voici pourquoi chacune tient.

- **Un run se rejoue.** À chaque reprise (après une pause, un crash, un worker perdu), la fonction du
  workflow repart du début. Une étape déjà faite rend son résultat enregistré au lieu de se refaire :
  c'est ce qui évite de payer deux fois. Sans frontière d'étape, le moteur ne sait pas ce qui est
  fait.
- **Une pause arrête tout.** `sleep("2h")` ou `waitFor(…, "10d")` rendent le run et ne gardent rien en
  mémoire. Node ne sait pas sauver une pile d'appels : on ne peut reprendre qu'en rejouant, donc il
  faut des étapes.
- **Les réglages ont besoin d'un endroit où s'accrocher** : essais et délai, transaction, ce qui défait
  l'étape, que faire quand elle échoue.
- **Une étape par `await`, faite automatiquement, ne marche pas.** Sa clé dépendrait de sa position
  dans le code : la moindre modification casserait les runs en cours. Et le code entre deux étapes
  est rejoué : `Date.now()` ou une lecture en base y donneraient une autre valeur.
- **Un nœud par expression rend l'organigramme illisible.** L'étape `reserve` ci-dessus contient une
  boucle, un update, un `if`/`throw`, deux inserts et une émission. Pour qui lit le workflow, ce qui
  compte c'est « Réserver, puis Payer, puis Attendre la livraison » ; le détail se lit dans l'étape.

## 3. La proposition en une page

- **Une étape est une méthode décorée `@Step`.** Son nom est sa clé dans le journal, ses réglages sont
  dans le décorateur, ses arguments sont ce sur quoi elle travaille.
- **`run(input)` est du code ordinaire** qui appelle ces méthodes : `if`, `for`, `try`, `catch`,
  `finally`, variables, calculs. L'organigramme se construit sur lui, ligne à ligne.
- **Les autres primitives sont des fonctions importées** : `sleep`, `waitFor`, `emit`, `rollback`,
  `group`, `stepInfo`, et `step` pour une petite étape écrite sur place. Plus de `ctx` à passer.
- **La base injectée** (`this.db`) est la transaction de l'étape quand l'étape est transactionnelle.
- **`try`, `catch` et `finally` ordinaires** remplacent `ctx.try`, grâce à une pause qui ne passe plus
  par une exception.
- **`group(nom, fn)`** remplace `ctx.scope` et donne son nom à un bloc : il préfixe les clés, borne ce
  que `rollback()` défait, et devient un cadre dans l'organigramme.
- **L'index vérifie ce que le moteur ne peut pas vérifier** : un effet hors étape dans `run()`, un état
  gardé sur `this`, une étape appelée sans `await`.
- **`ctx` reste le mécanisme interne du moteur.** La nouvelle écriture est une couche au-dessus du
  runner actuel, qui garde son journal, ses clés et ses tables.

## 4. Exemples

Chaque exemple donne le code d'aujourd'hui, le code proposé, et ce que montre l'organigramme.

### 4.1 Expédier une commande : une étape, une pause, une attente

Aujourd'hui :

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrderWorkflow implements WorkflowRun<Input> {
  async run(ctx: WorkflowContext, input: Input) {
    await ctx.step("label", (info) => print(input, info.idempotencyKey), {
      attempts: 3,
      backoff: "1s",
    });
    await ctx.sleep("cool_down", "1h");
    return ctx.waitFor("delivered", "order.delivered", {
      match: { orderId: input.orderId },
      timeout: "7d",
    });
  }
}
```

Proposé :

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrderWorkflow {
  constructor(private readonly printer: LabelPrinter) {}

  async run(input: Input) {
    await this.label(input);
    await sleep("1h");
    return waitFor(orderDelivered, { match: { orderId: input.orderId }, timeout: "7d" });
  }

  @Step({ attempts: 3, backoff: "1s" })
  async label(input: Input) {
    return this.printer.print(input, stepInfo().idempotencyKey);
  }
}
```

- `waitFor` prend la définition de l'événement : le contenu rendu est typé, sans paramètre générique.
- Les clés : `label`, `sleep`, `wait:order.delivered` ; une deuxième pause serait `sleep#2`. Un nom se
  donne si on le veut : `sleep("1h", { key: "cool_down" })`.

Organigramme : `Quand order.paid est émis` → `label · Étape, 3 essais, 1 s puis doublé` →
`Dormir 1 h` → `Attendre order.delivered, 7 j au plus` → `Fin`.

### 4.2 Réserver le stock en une seule transaction

```ts
@Workflow({
  slug: "checkout",
  trigger: { type: "http", method: "POST", path: "/checkout" },
  input: checkoutInput,
})
export class CheckoutWorkflow {
  constructor(private readonly db: Db) {}

  async run(input: CheckoutInput) {
    const products = await this.loadProducts(input.items);
    const total = totalOf(input.items, products); // du calcul pur : rejoué sans risque
    const order = await this.reserve(input, total);
    return { id: order.id, total_cents: total };
  }

  @Step()
  async loadProducts(items: Item[]) {
    return this.db
      .select()
      .from(productsTable)
      .where(
        inArray(
          productsTable.id,
          items.map((item) => item.product_id),
        ),
      );
  }

  @Step({ transactional: true })
  async reserve(input: CheckoutInput, total: number) {
    for (const item of input.items) {
      const reserved = await this.db
        .update(productsTable)
        .set({ stock: sql`${productsTable.stock} - ${item.quantity}` })
        .where(and(eq(productsTable.id, item.product_id), gte(productsTable.stock, item.quantity)))
        .returning({ id: productsTable.id });
      if (reserved.length === 0) throw new WorkflowError(409, "Not enough stock");
    }
    const [created] = await this.db
      .insert(ordersTable)
      .values({ customer_email: input.customer_email, total_cents: total })
      .returning();
    await this.db
      .insert(orderItemsTable)
      .values(input.items.map((item) => ({ order_id: created!.id, ...item })));
    await emit(orderPlaced, { order_id: created!.id, total_cents: total });
    return created!;
  }
}
```

- Dans `reserve`, `this.db` est la transaction de l'étape : les écritures, l'émission et
  l'enregistrement de l'étape partent ensemble, ou rien ne part.
- `totalOf` est du calcul pur : il peut rester dans `run()`. Une lecture en base, non : elle va dans
  une étape (`loadProducts`), sinon le rejeu pourrait lire autre chose.

Organigramme : `Quand on appelle POST /checkout` → `loadProducts · Étape` → `Code` (le calcul) →
`reserve · Transaction, émet order.placed` → `Rendre { id, total_cents }`.

### 4.3 Payer, et rembourser si la suite échoue

```ts
async run(input: CheckoutInput) {
  const order = await this.reserve(input, total);
  const charge = await this.charge(order);
  await this.notifyWarehouse(order);
  // Si notifyWarehouse échoue pour de bon : refund, puis release, du plus récent au plus ancien.
  return { id: order.id, charge: charge.body.id };
}

@Step({ transactional: true, undo: "release" })
async reserve(input: CheckoutInput, total: number) { /* … */ }

@Step({ attempts: 3, backoff: "2s", undo: "refund" })
async charge(order: Order) {
  return httpRequest({ method: "POST", url: "https://payments.example/charges", body: { order: order.id, amount: order.total_cents } });
}

/** Défait charge : reçoit ce que charge a rendu, puis ses arguments. */
@Step({ attempts: 5 })
async refund(charge: HttpResult<Charge>, order: Order) {
  return httpRequest({ method: "POST", url: `https://payments.example/charges/${charge.body.id}/refunds` });
}

@Step({ transactional: true })
async release(order: Order, input: CheckoutInput, total: number) { /* … */ }

@Step({ attempts: 3 })
async notifyWarehouse(order: Order) { /* … */ }
```

- `undo: "refund"` nomme la méthode qui défait. Elle reçoit le résultat de l'étape, puis ses
  arguments ; ses clés sont sous `undo:charge`, comme aujourd'hui.
- `httpRequest` lit seul la clé d'idempotence de l'étape en cours : plus besoin de passer `info`.

Organigramme : `reserve · Transaction` (Pour défaire : `release`) → `charge · Appel HTTP, 3 essais`
(Pour défaire : `refund`, 5 essais) → `notifyWarehouse · Étape` → `Rendre`.

### 4.4 Préparer chaque article : une boucle, un essai, défaire le bloc

C'est l'exemple le plus dur : la boucle de `fulfill-order` dans la démo. Aujourd'hui :

```ts
for (const [index, item] of input.items.entries()) {
  const itemCtx = ctx.scope(`items.${index}`);
  await itemCtx.try("pick", {
    steps: async (pickCtx) => {
      const slot = await pickCtx.step("reserve_slot", (info) => httpRequest({/* POST */}, info), {
        attempts: 4,
        backoff: "5s",
        undo: async (undoCtx, reserved) => {
          await undoCtx.step("free_slot", (info) => httpRequest({/* DELETE */}, info));
        },
      });
      if (slot.status === 409) throw new WorkflowError(409, "Out of stock in the warehouse");
    },
    catch: async (catchCtx) => {
      await catchCtx.rollback({ scope: "block" });
      await catchCtx.emit("item.backordered", {
        order_id: input.order_id,
        product_id: item.product_id,
      });
      missing.push(item.product_id);
    },
    finally: async (finallyCtx) => {
      await finallyCtx.step("log", async () => ({
        product: item.product_id,
        missing: missing.length,
      }));
    },
  });
}
```

Proposé :

```ts
const missing: string[] = [];
for (const item of input.items) {
  await group(`pick[${item.product_id}]`, async () => {
    try {
      const slot = await this.reserveSlot(item);
      if (slot.status === 409) throw new WorkflowError(409, "Out of stock in the warehouse");
    } catch {
      await rollback(); // les étapes de ce group : reserveSlot, défaite par freeSlot
      await emit(itemBackordered, { order_id: input.order_id, product_id: item.product_id });
      missing.push(item.product_id);
    } finally {
      await this.log(item.product_id, missing.length);
    }
  });
}

@Step({ attempts: 4, backoff: "5s", undo: "freeSlot" })
async reserveSlot(item: Item) {
  return httpRequest({ method: "POST", url: "https://warehouse.example/reservations", body: { product: item.product_id, quantity: item.quantity } });
}

@Step()
async freeSlot(reserved: HttpResult<Reservation>) {
  return httpRequest({ method: "DELETE", url: `https://warehouse.example/reservations/${reserved.body.id}` });
}

@Step()
async log(product: string, missing: number) {
  return { product, missing };
}
```

- Les clés : `pick[sku-1].reserveSlot`, `undo:pick[sku-1].reserveSlot.freeSlot`, `pick[sku-1].log`.
  Le `group` remplace `ctx.scope` ; une clé tirée de l'article est plus lisible dans le journal que
  l'index de la boucle, et ne bouge pas si l'ordre des articles change.
- `rollback()` défait les étapes du `group` le plus proche, ou tout le run hors de tout `group`.
  `rollback({ scope: "run" })` défait toujours tout le run.
- `catch` ne voit que les vrais échecs, et `finally` ne passe qu'une fois, à la vraie fin du bloc (voir
  5.4).

Organigramme : `Pour chaque élément de input.items` → cadre `pick` → cadre Essayer avec
`reserveSlot · Appel HTTP, 4 essais` (Pour défaire : `freeSlot`), `Si slot.status vaut 409` →
`Échouer 409` ; En cas d'échec : `Défaire ce bloc`, `Émettre item.backordered`, `Code` ;
Toujours : `log`.

### 4.5 Une étape qui peut échouer sans tout arrêter

```ts
const sent = await this.sendReceipt(order);
if (sent === null) await this.flagForSupport(order);

@Step({ attempts: 3, onFailure: { action: "skip", value: null } })
async sendReceipt(order: Order) { /* … */ }
```

Organigramme : `sendReceipt · Étape, 3 essais, en cas d'échec continuer avec null` →
`Si sent est vide` → `flagForSupport`.

### 4.6 Une fonction partagée entre workflows (ADR 0020)

```ts
@WorkflowFunction({ slug: "invoices" })
export class Invoices {
  constructor(private readonly db: Db) {}

  @Step({ attempts: 3 })
  async send(order: Order) { /* … */ }
}

// Dans un workflow : injectée, appelée comme une méthode
constructor(private readonly invoices: Invoices) {}

async run(input: Input) {
  await this.invoices.send(order); // clé : invoices.send
}
```

C'est ce que dit l'ADR 0020 : « appelée depuis un workflow, une fonction compte pour une étape ».
Le préfixe `invoices.` évite qu'elle croise une méthode `send` du workflow.

Organigramme : `send · Fonction invoices, 3 essais` ; un clic ouvre la fonction.

### 4.7 Une petite étape sans méthode

Une étape d'une ligne ne mérite pas toujours une méthode. `step` reste là, importé :

```ts
const now = await step("now", () => new Date()); // une date fixée une fois, rejouée telle quelle
const id = await step("id", () => crypto.randomUUID());
```

C'est aussi la parade aux valeurs qui changent à chaque rejeu (voir 6.1).

### 4.8 Dans une requête

Rien ne change : `engine.runSync(CheckoutWorkflow, body)` exécute le même code dans la requête, sans
journal ; `sleep` et `waitFor` y sont refusés, comme aujourd'hui.

### 4.9 Tester une étape seule

Hors d'un run, une méthode `@Step` est une méthode ordinaire : on la teste comme telle.

```ts
const workflow = new CheckoutWorkflow(testDb);
await expect(workflow.reserve(input, 1200)).rejects.toThrow("Not enough stock");
```

Les essais, la transaction de l'étape et ce qui la défait ne jouent alors pas : pour eux, on teste le
workflow entier avec les outils de test du moteur, comme aujourd'hui.

## 5. Comment ça marche dessous

### 5.1 Le run en cours

Le runner pose le run en cours dans un `AsyncLocalStorage` (il en a déjà un pour l'étape en cours)
avant d'appeler `run(input)`. `sleep`, `emit`, `@Step` et les autres le retrouvent là. Le module Nest
de la base fait le pont : `run: (ctx, input) => withRun(ctx, () => instance.run(input))`.

### 5.2 `@Step`

Le décorateur remplace la méthode par une enveloppe :

- dans un run, hors d'une étape : elle appelle le `step` du runner avec la clé, les réglages et
  `() => original.apply(this, args)` ;
- dans une étape : elle exécute la méthode comme du code ordinaire, qui fait partie de l'étape (voir
  6.12) ;
- hors d'un run : elle exécute la méthode comme du code ordinaire (tests, autre service).

L'enveloppe est liée à son instance, pour que `items.map(this.pick)` garde son `this`.

### 5.3 Les clés

Par ordre de préférence :

1. le nom de la méthode, ou `key` s'il est donné : `@Step({ key: "charge" })` ;
2. dans un `group`, préfixé par le nom du group : `pick[sku-1].reserveSlot` ;
3. pour une fonction, préfixé par son slug : `invoices.send` ;
4. si la même clé revient dans le même group, numérotée : `log#2`. Le moteur numérote déjà ainsi les
   émissions (`emit:order.paid#0`).

Une clé peut se tirer des arguments : `@Step({ key: (item: Item) => item.product_id })`.

### 5.4 La pause sans exception

Aujourd'hui, une pause lance une exception `Suspend`. Un `catch` ordinaire l'attraperait et un
`finally` ordinaire s'exécuterait à chaque pause : c'est pour cela qu'existe `ctx.try`. Le moteur
supporte déjà qu'on l'attrape (il la garde sur l'exécution), mais pas un `finally` qui tourne à chaque
pause.

La pause devient une promesse qui ne se résout jamais. Le runner voit la pause, enregistre ce qu'il
faut, rend le run, et laisse tomber la fonction suspendue : plus rien ne la référence, le ramasse-miettes
la reprend. Ainsi `catch` ne voit que les vrais échecs, et `finally` ne passe qu'à la vraie fin : ce
que promet `ctx.try` aujourd'hui, sans lui.

C'est le seul vrai changement dans le moteur. Les tests de torture du moteur (`src/torture`) sont là
pour le valider.

### 5.5 `group` et `rollback`

Le moteur ne voit pas où commence un `try` ordinaire. `group(nom, fn)` lui donne cette limite : il
note où commencent les étapes à défaire, comme `ctx.try` le fait aujourd'hui (`undosFrom`), et préfixe
les clés. `rollback()` défait depuis le début du `group` le plus proche, ou depuis le début du run.
Comme aujourd'hui, il ne s'utilise que dans un `catch` ; mais le moteur ne voit plus un `catch`
ordinaire, c'est donc l'index qui le vérifie.

Après une pause ou un crash, le rejeu rappelle les mêmes étapes avec les mêmes arguments : chaque
enveloppe retrouve de quoi se défaire, comme les fonctions `undo` d'aujourd'hui retrouvent leurs
variables.

### 5.6 La base

Le `Db` injecté dans les workflows et les fonctions passe par le run en cours : dans une étape
transactionnelle, il écrit dans sa transaction ; ailleurs, c'est la base ordinaire.

### 5.7 Ce que l'index lit

Le lecteur (`@repo/element-index`) lit `run()` comme il lit aujourd'hui la fonction du workflow :

- `await this.m(…)`, où `m` porte `@Step` : une étape, avec ses réglages tirés du décorateur, et sa
  méthode `undo` repliée dessous ;
- `await this.f.m(…)`, où `f` est une fonction injectée : une étape de fonction, lue dans son fichier
  par l'index ;
- `sleep`, `waitFor`, `emit`, `rollback`, `step` : leurs nœuds ;
- `group`, `if`, `for`, `try` : des cadres et des branches ;
- le reste : des blocs de code, regroupés comme aujourd'hui.

Un clic sur une étape ouvre sa méthode ; le tiroir montre son code.

## 6. Les problèmes à prévoir

Pour chacun : ce qui arrive, et la parade. « Index » veut dire un problème affiché dans l'éditeur ;
« moteur », une erreur claire à l'exécution.

### Rejeu

| #   | Problème                                                                                                 | Ce qui arrive                                                                                    | Parade                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 6.1 | Un effet hors étape dans `run()` : `Date.now()`, `Math.random()`, `fetch`, `this.db`, un service injecté | Au rejeu, une autre valeur : le run prend un autre chemin, refait une étape ou casse sur une clé | Index : « effet hors étape » ; `step("now", () => new Date())`                                                             |
| 6.2 | Un état gardé sur `this` (`this.missing = []`)                                                           | La classe est un provider Nest, une seule instance pour tous les runs : deux runs se mélangent   | Index : interdit d'écrire dans `this` dans une classe de workflow ; les données passent par les arguments et les résultats |
| 6.3 | Une étape appelée sans `await`                                                                           | Elle tourne en même temps que la suivante ; le runner n'en fait qu'une à la fois                 | Moteur : refuse une étape qui commence pendant une autre ; index : « étape non attendue »                                  |
| 6.4 | `Promise.all` sur des étapes                                                                             | Même chose                                                                                       | Refusé d'abord (moteur et index) ; le parallèle viendra plus tard, avec ses clés                                           |
| 6.5 | Un rappel qui part après la pause ou la fin du run (un minuteur, un écouteur d'événement)                | Il appelle une étape d'un run qui n'est plus là                                                  | Moteur : erreur « le run n'est plus en cours », comme `assertRunning` aujourd'hui                                          |

### Clés et versions

| #   | Problème                                                                       | Ce qui arrive                                                                                     | Parade                                                                                                                             |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 6.6 | Renommer une méthode (F2 dans l'éditeur)                                       | Nouvelle clé : un run en cours ne retrouve pas son étape et la refait, donc un paiement deux fois | L'outil compare les clés au commit et monte la version (ADR 0022) ; `@Step({ key: "charge" })` fige le nom                         |
| 6.7 | Ajouter un appel d'une étape déjà là, plus haut dans `run()`                   | Les numéros glissent : `log#2` devient `log#3`                                                    | Même comparaison au commit, sur la suite des clés ; dans une boucle, un `group` ou une clé tirée des arguments plutôt qu'un numéro |
| 6.8 | Deux fonctions avec une méthode du même nom                                    | Collision de clés                                                                                 | Préfixe par le slug de la fonction                                                                                                 |
| 6.9 | Une clé tirée des arguments qui n'est pas unique (deux lignes du même article) | Clé en double : le run échoue, comme aujourd'hui (règle 2)                                        | Le message nomme la clé ; à documenter                                                                                             |

### Appels de méthode

| #    | Problème                                                                | Ce qui arrive                                                                            | Parade                                                                       |
| ---- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 6.10 | `items.map(this.pick)` perd `this`                                      | `this` indéfini dans la méthode                                                          | L'enveloppe est liée à son instance (5.2)                                    |
| 6.11 | `@Step` sur une propriété fléchée, une méthode `#privée` ou statique    | Les décorateurs de Nest (legacy) ne s'y posent pas                                       | Index : « une étape est une méthode de la classe »                           |
| 6.12 | Une étape appelée dans une étape                                        | Elle fait partie de l'étape qui l'appelle : ses essais et ce qui la défait ne jouent pas | Index : avertissement ; règle 4 inchangée                                    |
| 6.13 | Une étape définie dans une classe parente, ou appelée par `this[nom]()` | Le moteur s'en sort ; l'organigramme ne la voit pas                                      | Index : bloc de code ; suivre `extends` plus tard                            |
| 6.14 | Une étape appelée depuis une fonction utilitaire, pas depuis `run()`    | Le moteur s'en sort ; l'organigramme ne la voit pas                                      | Conseiller d'appeler les étapes depuis `run()` ; suivre ces appels plus tard |

### Erreurs

| #    | Problème                                                                                             | Ce qui arrive                                                                                                                                                                                    | Parade                                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.15 | Un `catch` ordinaire attrape une erreur du moteur (clé en double, événement non déclaré, bail perdu) | Le code continue comme si de rien n'était                                                                                                                                                        | Moteur : l'erreur reste posée sur l'exécution ; l'étape suivante la relance et le run finit en échec quoi qu'en dise le `catch` (le moteur garde déjà une pause attrapée) |
| 6.16 | `catch (e) { if (e instanceof BankDeclined) … }`                                                     | Au rejeu, une étape échouée relance une `WorkflowError` (statut gardé) ou une `StepFailedError` du même nom, jamais `BankDeclined` : le rejeu prend un autre chemin. C'est déjà vrai aujourd'hui | Comparer `error.name` ou le statut d'une `WorkflowError` ; index : avertissement sur `instanceof` autour d'une étape ; plus tard, déclarer ses classes d'erreur au moteur |
| 6.17 | Réessayer à la main dans une boucle (`while (true) try { await this.charge(…) } catch {}`)           | Une clé par tour, et un run qui ne finit pas                                                                                                                                                     | `attempts` et `backoff` sont faits pour ça ; à documenter                                                                                                                 |

### Pause

| #    | Problème                                                                             | Ce qui arrive                                       | Parade                                                                                                |
| ---- | ------------------------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 6.18 | `try { await sleep("1h") } finally { … }` en comptant que `finally` passe à la pause | Il ne passe pas : la pause n'est pas une fin        | C'est voulu (même règle que `ctx.try`) ; à documenter                                                 |
| 6.19 | Deux pauses à la fois (`Promise.race([waitFor(…), sleep(…)])`)                       | Le runner ne sait suivre qu'une attente             | Refusé ; le délai de `waitFor` couvre ce cas                                                          |
| 6.20 | La fonction suspendue n'est jamais reprise                                           | Mémoire gardée si quelque chose la référence encore | Rien ne doit la référencer ; tests de torture avec des milliers de pauses et une mesure de la mémoire |

### Base de données

| #    | Problème                                            | Ce qui arrive                                                  | Parade                                                |
| ---- | --------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| 6.21 | `this.db` écrit dans une étape non transactionnelle | Un crash juste après l'écriture la refait (règle 3)            | Index : avertissement, proposer `transactional: true` |
| 6.22 | Un appel HTTP dans une étape transactionnelle       | La transaction reste ouverte pendant l'appel, avec ses verrous | Index : avertissement                                 |

### Journal et secrets

| #    | Problème                                                                | Ce qui arrive                             | Parade                                                                                                                             |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 6.23 | Les arguments affichés dans le journal contiennent un secret (un jeton) | Il reste en base, visible dans la console | `@Step({ input: false })`, ou `input: (order) => ({ id: order.id })` pour choisir ; masquer les clés `token`, `password`, `secret` |
| 6.24 | Des arguments énormes                                                   | Journal trop lourd                        | Tronqués à l'affichage ; les résultats gardent leur limite de 256 Kio                                                              |

### Outils

| #    | Problème                        | Ce qui arrive                                                          | Parade                                                        |
| ---- | ------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| 6.25 | Les décorateurs de méthode      | Nest utilise déjà les décorateurs legacy ; Rspack et tsc les compilent | Rien à ajouter, pas de nouvelle dépendance                    |
| 6.26 | `undo: "refund"` est une chaîne | TypeScript ne vérifie pas le nom                                       | Index : le nom doit exister et prendre le résultat de l'étape |

## 7. Ce qu'on perd

- **Le code d'une étape n'est plus dans `run()`.** On le lit en ouvrant sa méthode ; l'organigramme et
  le tiroir y mènent en un clic.
- **`this.charge()` ne se voit pas durable** au premier coup d'œil. Le `@Step` est visible ; l'éditeur
  peut le marquer au-dessus de la méthode.
- **Une étape ne capture plus les variables locales.** Ce dont elle a besoin passe par ses arguments :
  c'est plus explicite, et c'est ce que le journal peut montrer.

## 8. Ce qui existe ailleurs

| Outil                                  | Comment on écrit une étape                                                                    | Proche de            |
| -------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------- |
| DBOS                                   | `@DBOS.workflow()` et `@DBOS.step()` sur des méthodes, étapes repérées par l'ordre des appels | cette proposition    |
| Temporal                               | les effets dans des « activités » appelées comme des fonctions ; le workflow est rejoué       | même idée de rejeu   |
| Restate, Inngest, Cloudflare Workflows | `ctx.run(…)`, `step.run("id", fn)`, `step.do(…)` avec une fonction en argument                | notre forme actuelle |
| Vercel Workflow                        | directives `"use workflow"` et `"use step"` transformées au build                             | voir 9.3             |

## 9. Les autres voies, écartées

1. **Garder `ctx`.** Explicite, mais bruyant : c'est ce qu'on veut quitter.
2. **Des fonctions importées, les étapes restant des fonctions en argument** (`step("reserve", async () => …)`).
   Retire `ctx`, garde le bruit des fonctions imbriquées et des chaînes. On le garde pour les petites
   étapes (4.7).
3. **Des directives compilées** (`"use step"`). Il faudrait un plugin pour Rspack et pour le serveur de
   langage de l'éditeur, et le sens du code dépendrait d'une transformation invisible.
4. **Une étape par `await`, automatique.** Écartée pour les raisons de la section 2.
5. **Des activités par proxy, façon Temporal** (`const { charge } = steps<Activities>({ attempts: 3 })`).
   Les réglages vont au proxy plutôt qu'à chaque étape, et l'injection de Nest s'y prête mal.

## 10. Les choix à trancher

1. **La forme** : des méthodes `@Step`, et `step()` sur place pour les petites étapes. Recommandé.
2. **Les clés** : le nom de la méthode ou `key` ; préfixées par `group` et par le slug d'une fonction ;
   numérotées seulement en dernier recours. Recommandé.
3. **`try`, `catch` et `finally` ordinaires**, donc la pause par une promesse qui ne se résout pas.
   Recommandé : c'est ce qui rend le code vraiment ordinaire.
4. **`group(nom, fn)`** remplace `ctx.scope` et `ctx.try` : préfixe des clés, limite de `rollback()`,
   cadre de l'organigramme. Recommandé.
5. **Ce que le journal montre des arguments** : tout par défaut, avec les clés sensibles masquées et
   `input` pour choisir ; ou rien par défaut, comme l'option `input` aujourd'hui. À trancher : je
   penche pour tout montrer, c'est ce qui rend le journal utile.
6. **Les règles que l'index fait respecter** : effet hors étape dans `run()`, écriture dans `this`,
   étape non attendue, étape dans une étape, `undo` inconnu, `rollback()` hors d'un `catch`.
   Recommandé.
7. **La bascule** : sans compatibilité publique avec `ctx`, qui reste interne au moteur. Le projet n'a
   pas encore d'utilisateur. Recommandé.

## 11. Le plan, en lots

1. **L'ADR 0023, puis le moteur** : le run dans un `AsyncLocalStorage`, `@Step`, les fonctions
   importées, la pause par une promesse, `group` et `rollback`, le `Db` qui suit la transaction de
   l'étape, `httpRequest` qui lit seul la clé d'idempotence. Les tests du moteur passent à la nouvelle
   écriture, plus de nouveaux tests :
   - un `catch` qui attrape une erreur du moteur ;
   - `instanceof` au rejeu ;
   - la numérotation des clés ;
   - `rollback` dans un `group` ;
   - `runSync` ;
   - la mémoire après des milliers de pauses.
2. **L'index et l'organigramme** sur les méthodes et les fonctions injectées, avec les problèmes de 6.
3. **Le générateur** écrit des méthodes, puis check-project.
4. **La démo, le README du moteur et la maquette V2-code** passent à la nouvelle écriture.

Le premier lot est le plus gros, et le seul qui touche au moteur ; les trois autres suivent la forme
qu'il fixe.
