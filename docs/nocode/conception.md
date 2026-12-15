# Plateforme no-code générateur — conception

> Notes issues de la session de cadrage du 8 novembre 2026.
> Statut : brouillon validé sur les grandes lignes, à transformer en ADR dans `docs/decisions/`.

---

## 1. Vision

Une plateforme no-code qui **génère du vrai code** : un monorepo entier par projet, avec des applications de tout type (base de données, API, workflows, site web, bot Discord, app mobile).

- **Générateur, pas interpréteur.** L'utilisateur repart avec un projet TypeScript lisible et autonome. C'est le principal différenciateur face à Xano, Appsmith ou Windmill, qui exécutent les apps sur leur propre runtime sans export du code.
- **Brique de base : les événements et les workflows.** Tout est soit une source d'événements (requête HTTP, ligne créée en base, commande Discord, cron, bouton dans l'app), soit une réaction à un événement. Les cibles (API, web, bot, mobile) sont des « surfaces » qui émettent des événements et affichent des données.
- **En une phrase :** un Xano dont on peut partir avec le code.

### Références

| Produit     | Ce qu'on reprend                                                                                                                                                                                    | Ce qu'on ne reprend pas                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| FlutterFlow | Le modèle générateur.                                                                                                                                                                               | Une seule cible (Flutter), et un code custom confiné dans des dossiers à part : ici, la régénération fusionne. |
| Xano        | Endpoint = entrées + pile d'étapes + réponse. Triggers de table déclenchés quelle que soit l'origine de la modification. Représentation texte (XanoScript) synchronisée avec le visuel.             | Aucun export de la logique métier.                                                                             |
| Windmill    | Flow stocké comme liste structurée et affiché comme graphe. Entrées d'étape statiques ou expressions JS. Formulaire généré depuis la signature d'un script. Retries, suspension, réponse anticipée. | Runtime propriétaire, multi-langages.                                                                          |
| Appsmith    | —                                                                                                                                                                                                   | Interpréteur : export en JSON uniquement.                                                                      |

---

## 2. Architecture

```
Machine du développeur
  ├─ Navigateur : la console et l'éditeur ──▶ lit Local directement (localhost)
  └─ Projet local (pnpm dev) : l'environnement Local, et son mode test

Serveur de l'outil (une seule image, ADR 0021)
  ├─ Outil : API et site ──▶ base de l'outil (Postgres, Valkey)
  │        │ liste fermée d'actions
  │        ▼
  └─ Exécuteur : un dossier et un utilisateur par projet
       (git, pnpm, tsc, drizzle-kit, serveur de langage, Dev de chaque projet, sa base et son mode test)
              │ git fetch, commit, push
              ▼
Dépôt git du projet, la référence : un monorepo TypeScript
  ├─ apps/<application>/   rangée en dossiers, comme écrite à la main
  └─ packages/             ce que plusieurs applications partagent
              │ déployé par le développeur, où il veut
              ▼
Staging et Production ──▶ API d'administration ──▶ console de l'outil
```

- **Un projet, un monorepo.** Un projet de l'éditeur contient plusieurs applications, de types différents ou non : deux API, un front, un bot. Elles vivent ensemble, dans le même monorepo.
- **Comme écrit à la main.** Pas de dossier `generated/` : le code est rangé en dossiers (`apps/api/src/orders/`, `packages/db/src/tables/orders.ts`). Rien ne dépend de la plateforme : le monorepo est dans le dépôt git de l'utilisateur, et il vit sans elle.
- **Le dépôt git est la référence (ADR 0019).** Le code TypeScript est la définition : il n'y a plus de régénération. Ce que l'outil a écrit (le moteur, l'API d'administration, la configuration) se met à jour par une demande de fusion, quand le développeur le demande (ADR 0030).
  - L'outil lit le code, le réimprime après une modification visuelle, et le commite quand l'utilisateur le demande.
  - Ce que les développeurs poussent, l'outil le relit.
  - Un brouillon parti d'un commit plus ancien se fusionne à trois avec le code du moment (`git merge-file`).
- **L'exécuteur (ADR 0020, 0021).** Un processus de l'image de l'outil fait tout le travail des projets, avec un dossier et un utilisateur système par projet : récupérer et pousser le dépôt, installer, `tsc`, le lint, drizzle-kit, le serveur de langage de l'éditeur de code. Il fait aussi tourner l'environnement Dev de chaque projet. L'outil ne lui parle que par une liste fermée d'actions, et le code des projets ne voit jamais la base ni les secrets de l'outil.
- **Quatre environnements (ADR 0020).** Local (la machine du développeur, lue par le navigateur), Dev (dans l'exécuteur, sur `dev`), Staging et Production (chez l'hébergeur). Le mode test de l'éditeur suit l'environnement choisi : Local ou Dev ; Staging et Production se testent sur l'application déployée elle-même (révision du 9 décembre 2026).
- **Une base à part pour les monorepos générés.** `packages/generator/base`, que la plateforme maîtrise entièrement. Rien ne vient de template-monorepo, qui n'a rien à voir avec ce projet.
- **Nos propres générateurs.** Un par type d'application (API Nest, web Vite, bot Necord, mobile Expo), plus les packages ; pas de `turbo gen`, pour contrôler exactement ce qui est écrit. Ils créent le monorepo de départ d'un projet, et le squelette d'un nouvel élément ; ensuite, le code vit dans le dépôt.
- **Un projet minimal (ADR 0025).** Un projet part du socle seul : pnpm, Turborepo, TypeScript, oxlint et oxfmt, son README. Aucune application n'est imposée. Le premier élément qui en a besoin apporte sa pièce : une API avec « Nouvelle application », la base de données (`packages/db`, Postgres) avec la première table, le moteur (`packages/workflow`, `packages/queue`, Valkey) avec le premier workflow, événement ou fonction. Une pièce inutilisée ne part que si l'utilisateur la retire.
- **Packages partagés.** Ce qu'une seule application utilise reste chez elle. Ce que deux applications ou plus utilisent d'un dossier (événements, fonctions) devient le package de ce dossier (`packages/orders-shipping` pour `orders/shipping`, `packages/shared` pour la racine). Les tables vont toutes dans `packages/db`, car la base est commune. Plus tard viendront les schémas qu'une API échange avec son front…
- **Des dossiers, pas de modules propres à l'outil (ADR 0019).** Les éléments se rangent dans des dossiers et des sous-dossiers. Un dossier a son module NestJS quand il en a besoin, et l'éditeur ajoute un nouvel élément aux `providers` du module le plus proche. L'utilisateur n'a jamais à créer de dossier pour avancer : l'éditeur range dans le dossier ouvert.
- **La plateforme ne contient aucune application d'utilisateur :** ni ses tables, ni son code, ni ses tests. Le code généré se vérifie dans un projet à part (`pnpm --filter @repo/generator check-project`).
- **Fonctions écrites à la main (ADR 0020, 0023) :** il n'y a plus de blocs. Une fonction, écrite dans l'éditeur ou à la main, est une classe injectable `@WorkflowFunction` dans un fichier `.function.ts`. Ses méthodes `@Step` sont des étapes, sous son slug. Un workflow l'injecte et l'appelle, et l'éditeur décompose son corps comme celui d'un workflow.

```ts
// apps/api/src/billing/invoices.function.ts, écrit à la main
@WorkflowFunction({ slug: "invoices" })
export class Invoices {
  @Step({ attempts: 3 })
  async send(orderId: string, email: string) {
    return httpRequest({
      method: "POST",
      url: "https://billing.example/invoices",
      body: { order_id: orderId, email },
    });
  }
}

// Dans un workflow qui la reçoit par injection : une étape de clé invoices.send.
await this.invoices.send(order.id, input.email);
```

- **Deux bases distinctes :** la base de la plateforme stocke les brouillons édités dans l'éditeur, par branche et par fichier ; chaque application a sa propre base, avec un registre de ce qui est déployé.
- **Aperçu en direct (à concevoir) :** lancer le projet dans l'exécuteur (HMR Vite pour le front, mode watch de Nest pour l'API), affiché dans l'éditeur via une iframe.

### Ordre des cibles

1. Données, événements, workflows et API : le noyau, sans lequel aucune autre cible n'a de sens.
2. Bot Discord : petite surface d'interface, et le meilleur test du modèle d'événements avec une source externe.
3. Web : l'éditeur de pages (canevas, mise en page, responsive) est le morceau le plus cher du projet.
4. Mobile : Expo réutiliserait le savoir-faire React.

---

## 3. Modèle de workflow

- Un workflow = **un déclencheur** (HTTP, événement, cron, table, Discord…) + **des entrées** (schéma Zod) + **une pile d'étapes** avec blocs imbriqués (Si, Pour chaque, Essayer) + **une réponse** éventuelle.
- **Une pile dans chaque workflow, un graphe entre les workflows.** La pile _est_ le TypeScript : l'éditeur la lit dans le code et l'y réécrit (ADR 0019). Le graphe sert seulement à visualiser quel événement déclenche quel workflow.
- **Un endpoint d'API est un workflow déclenché par HTTP.** Ses entrées Zod alimentent la spec OpenAPI et le client orval du template.
- **L'étape `emit`** fait le pont entre le synchrone (la requête HTTP) et l'asynchrone (les workflows qui réagissent ensuite).
- **Les valeurs** sont du TypeScript. On distingue trois formes :
  - un littéral ;
  - une référence, c'est-à-dire un chemin de noms comme `input.product_id` ou `product.stock`, que l'éditeur montre en pastille et propose dans son sélecteur ;
  - une expression : tout le reste.
- **Synchrone ou durable se déduit du déclencheur :** un workflow HTTP s'exécute dans la requête, tous les autres sont durables. `sleep` et `waitFor` sont refusés dans un workflow HTTP, par l'éditeur et par `nocode check`.

### Le code, seule source

Depuis l'ADR 0019, le code TypeScript du projet est la définition. L'éditeur le lit sans l'exécuter, en fait un modèle en mémoire (les schémas Zod de `packages/definition`), puis le réimprime et le formate après une modification visuelle. Aucun JSON n'est écrit.

```
apps/api/src/
  app.module.ts                        le module racine de l'application
  orders/
    orders.module.ts                   un module NestJS, quand le dossier en a besoin
    order-created.event.ts             un événement : defineEvent
    create-order.workflow.ts           un workflow : une classe @Workflow
    shipping/
      shipping.module.ts
      ship-order.workflow.ts
  billing/
    send-invoice.function.ts           une fonction : une classe @WorkflowFunction
packages/db/src/tables/orders.table.ts une table : Drizzle, une par fichier
```

- **Un élément, un fichier, reconnu par son suffixe (ADR 0020)** : `.workflow.ts`, `.function.ts`, `.event.ts`, `.table.ts`, et plus tard `.type.ts`. Le fichier vit dans n'importe quel dossier. Les tables restent dans `packages/db`.
- **Les dossiers remplacent les modules de l'outil.** Un dossier n'a de module NestJS que s'il en a besoin. L'application qui sert un élément est celle du dossier `apps/<application>` qui le contient.
- **L'identité d'un élément est stable**, et elle ne dépend pas du chemin du fichier :
  - pour un workflow, le `slug` de son décorateur ;
  - pour un événement, son nom ;
  - pour une table, son nom.

  `name` n'est que le libellé affiché.

- **Les clés d'étapes sont stables.** La clé d'une étape est le nom de sa méthode `@Step` (`product`), ou celui que lui donne `key` : c'est ce que le journal des runs retient. Seuls les étapes, `sleep`, `waitFor` et `group` ont une clé, sous celle du `group` où ils sont (ADR 0023).
- **La découverte suit celle de NestJS.** Un workflow est une classe `@Workflow` enregistrée dans les `providers` d'un module de l'application. `nocode check` signale une classe décorée qui n'est dans aucun module.
- **Les noms en snake_case.** Les clés, les colonnes et les étapes gardent ce nom dans le code et ses expressions : `input.product_id`. Le code écrit à la main reste en camelCase.
- **La documentation.** Un workflow peut porter une `description` en Markdown (20 000 caractères au plus) : à quoi il sert, comment l'appeler. Elle vit dans son décorateur, puisque l'application doit la lire. L'API la donne à sa route dans son OpenAPI et dans sa description d'administration. L'éditeur la modifie, avec la source et l'aperçu côte à côte.
- **La transaction.** C'est une méthode `@Step({ transactional: true })`. Ses écritures, faites avec la base injectée `WORKFLOW_DB`, et ses émissions partent ensemble.
- **Les conditions en base ne sont pas des expressions.** `gte`, `increment` ou `decrement` sont exécutés par Postgres dans la requête : c'est ce qui départage deux écritures simultanées.
- **Les sorties sont les types.** Ce que rend une étape est son type TypeScript. Le serveur de langage du conteneur le donne à l'éditeur, qui propose alors `product.stock` dans son sélecteur.
- **Les fonctions** se déclarent avec `@WorkflowFunction`, qu'elles soient écrites dans l'éditeur ou à la main. L'éditeur lit leur signature et décompose leur corps sans les exécuter. Appelée depuis un workflow, une méthode `@Step` d'une fonction compte pour une étape.
- **La validation** passe par trois contrôles :
  - la lecture du sous-ensemble connu ;
  - le lint de durabilité ;
  - `tsc` dans le conteneur, à chaque commit.

Ce que l'éditeur reconnaît dans le code :

| Dans l'éditeur               | Dans le code                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Étape                        | une méthode `@Step`, appelée par `await this.clé(…)` ; ou `await step("clé", fn)`, écrite sur place                                                                                        |
| Réglages d'une étape         | les réglages de `@Step` : `attempts`, `backoff`, `onFailure`, `undo`, `transactional`                                                                                                      |
| Appel HTTP                   | `httpRequest({ method, url, body })` dans une étape                                                                                                                                        |
| Appeler une fonction         | `await this.invoices.send(…)`, une fonction injectée                                                                                                                                       |
| Si                           | `if (…) { … } else { … }`                                                                                                                                                                  |
| Pour chaque                  | `for (const [index, item] of items.entries())`, avec un `group` par tour                                                                                                                   |
| Essayer                      | `try { … } catch { … } finally { … }`                                                                                                                                                      |
| Groupe                       | `group("nom", async () => { … })`                                                                                                                                                          |
| Dormir, attendre             | `sleep("1h")`, `waitFor(orderDeliveredEvent, { match, timeout })`                                                                                                                          |
| Émettre                      | `emit(orderCreatedEvent, { … })`                                                                                                                                                           |
| Échouer                      | `throw new WorkflowError(409, "…")`                                                                                                                                                        |
| Rendre                       | `return …` ; dans un `group`, ce que le groupe rend                                                                                                                                        |
| Défaire                      | `rollback()` ou `rollback({ scope: "run" })`, dans un `catch`                                                                                                                              |
| Transaction                  | `@Step({ transactional: true })`                                                                                                                                                           |
| Lire, insérer, mettre à jour | dans une étape, `this.db.select().from(t).where(…).limit(1)`, `this.db.insert(t).values({ … })` ou `this.db.update(t).set({ … }).where(…)` ; des conditions `eq` à `lte` jointes par `and` |
| Tout autre code              | un bloc de code opaque, modifiable dans la vue Code                                                                                                                                        |

Dans un workflow durable, la condition d'un Si qui lit autre chose que des étapes est journalisée comme une étape, par exemple `step("late", async () => delivered === null)` : relue au rejeu, elle doit rendre la même réponse.

### À alléger avant d'écrire ce code à la main

Le code d'aujourd'hui a été pensé pour être généré. Le voici écrit par des personnes : il doit d'abord être allégé. Ces changements touchent le moteur, et se font dans nocode-platform (`packages/workflow` et `packages/generator/base`).

- **Le champ `module` du décorateur** disparaît : le dossier le dit. L'API d'administration donne, pour chaque workflow, le module NestJS qui le déclare (`OrdersShippingModule`), aucun pour le module racine `AppModule` ; la console range ses workflows par lui (choix du propriétaire, 14 décembre 2026).
- **`emits` et `waits`** sont lus dans le code par l'outil. S'ils restent dans le décorateur pour l'API d'administration, le lint vérifie qu'ils correspondent au code.
- **L'entrée répétée de chaque étape** (`input: () => (…)`, pour le journal) a disparu (ADR 0023) : le journal montre les arguments de la méthode, les clés qui nomment un secret masquées, et une adresse sans sa query.
- **Les opérations en base s'écrivent en Drizzle** (décidé le 6 décembre 2026, plutôt que des aides du moteur) : l'éditeur en reconnaît les formes que le générateur écrit (lire une ligne, insérer, mettre à jour, des conditions jointes par `and`), dans le tableau ci-dessus et l'ADR 0019. Une autre requête s'affiche comme une étape de code.

### Exemple

Le workflow `create-order` (dans les conventions des ADR 0020 et 0023 : `apps/api/src/orders/workflows/create-order.workflow.ts`), tel que le générateur l'écrit aujourd'hui pour le projet d'exemple Boutique :

```ts
export const createOrderInput = z.object({ product_id: z.uuid(), quantity: z.int().min(1) });

type Input = z.output<typeof createOrderInput>;

@Workflow({
  slug: "create-order",
  name: "Créer une commande",
  module: "orders",
  version: 1,
  trigger: { type: "http" },
  route: { method: "POST", path: "/orders" },
  input: createOrderInput,
  emits: ["order.created"],
})
export class CreateOrderWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const product = await this.product(input);
    if (product.stock < input.quantity) {
      throw new WorkflowError(409, "Not enough stock");
    }
    const { order } = await this.save(input, product);
    return order;
  }

  @Step()
  async product(input: Input) {
    const [productRow] = await this.db
      .select()
      .from(productsTable)
      .where(eq(productsTable.id, input.product_id))
      .limit(1);
    if (!productRow) {
      throw new WorkflowError(404, "Unknown product");
    }
    return productRow;
  }

  @Step({ transactional: true })
  async save(input: Input, product: StepOutput<CreateOrderWorkflow, "product">) {
    const [orderRow] = await this.db
      .insert(ordersTable)
      .values({ product_id: product.id, quantity: input.quantity })
      .returning();
    if (!orderRow) {
      throw new Error("orders: the row was not written");
    }
    const order = orderRow;
    await emit("order.created", {
      order_id: order.id,
      product_id: order.product_id,
      quantity: order.quantity,
    });
    return { order };
  }
}
```

Une fois allégée, l'étape `product` pourrait s'écrire ainsi. C'est une esquisse : la forme des aides reste à décider.

```ts
@Step()
async product(input: Input) {
  return dbGet(productsTable, { id: input.product_id }, { orFail: [404, "Unknown product"] });
}
```

Cette classe est un provider de son module Nest, et peut recevoir des services par injection, dont `WORKFLOW_DB` : la base qui suit l'étape en cours. Autour d'elle, un contrôleur pour le déclencheur HTTP la lance par `this.workflows.run(CreateOrderWorkflow, body)`. Un workflow déclenché par `order.created` est durable, exécuté par le moteur.

### Versioning des workflows

- **Les clés des étapes viennent du code** et sont stables.
- **L'outil compare deux versions du code d'un workflow**, lues en modèle, étape par étape.
  - Sont compatibles : ajouter une étape en fin de workflow, ou changer un réglage. Il y a deux exceptions : changer la condition d'un Si ou les éléments d'une boucle. Relus au rejeu, ils enverraient un run déjà passé par `then` dans `else` (une expression est journalisée, et peut devenir une autre expression).
  - Sont cassants :
    - supprimer, réordonner ou remplacer une étape ;
    - en ajouter une dans un bloc ;
    - changer son opération, sa table, son bloc ou son événement ;
    - lire après une transaction une valeur qu'elle ne rendait pas ;
    - changer le déclencheur.
  - Un workflow qui était HTTP n'a aucun run en cours : il ne change pas de version, même s'il devient durable.
- **La règle : « Un run garde jusqu'au bout le code avec lequel il a démarré. »** Le détail est dans l'ADR 0022.
- **Un changement cassant d'un workflow durable crée une nouvelle version**, le `version` de son décorateur, qui garde le nom du workflow. C'est l'outil qui l'augmente, au commit, jamais l'utilisateur. L'ancienne reste dans le code à côté (`FulfillOrderWorkflowV1`, dans `fulfill-order.v1.workflow.ts`) pour les runs qui l'utilisent encore. Son retrait est proposé quand plus aucun run pas fini ne l'utilise, jamais fait tout seul (statuts `draining` puis `retired`).
- **L'avertissement vient au déploiement**, jamais pendant l'édition. `nocode check --env` compare le code à ce qui tourne, et dit combien de runs pas finis une modification touche. Un run dont la version n'est dans le code d'aucune instance en marche est « bloqué : version absente ». La version courante ne descend jamais toute seule.
- **L'historique des changements, c'est git** : il n'y a plus de numéro de publication propre à l'outil.

---

## 4. Moteur d'exécution durable

### 4.1 Décision : un moteur maison

Pour ce produit, l'exécution fait partie de la valeur : inspecter un run étape par étape dans l'éditeur, relancer depuis une étape, figer un résultat pour tester la suite, versionner à notre façon. n8n et Windmill ont chacun leur propre moteur pour cette raison.

Alternatives étudiées :

- **DBOS Transact** : librairie MIT, Postgres seul, mature. Écartée pour garder la maîtrise du modèle de runs et de l'observabilité.
- **TanStack Workflow** : API très proche de la nôtre (`ctx.step`, `ctx.sleep`, `ctx.waitForEvent`), stockage au choix, mais encore en v0.
- **Temporal, Hatchet, Restate, Inngest, Trigger.dev** : exigent un serveur séparé, trop lourd pour chaque app générée.

Le code généré ne dépend que de l'interface de `@repo/workflow`. Un adaptateur vers un moteur existant reste donc possible plus tard.

### 4.2 Modèle d'exécution

- **Rejeu avec mémorisation.** À chaque reprise, la fonction du workflow est réexécutée depuis le début. Les étapes déjà terminées renvoient leur résultat stocké au lieu d'être exécutées à nouveau.
- **Postgres est la source de vérité.** BullMQ (sur Valkey) sert uniquement à réveiller les runs et ne porte aucun état.
- **Le déterminisme se vérifie à la lecture.** Le générateur met chaque effet dans une étape. Dans le code écrit à la main, l'index signale un effet hors étape dans `run` : `Date.now()`, `Math.random()`, un appel HTTP, `this.db`.
- **Les clés d'étape sont des chemins** (`notify[3].sendMail`, `undo:charge.refund`), grâce à un `group` par itération. Une clé qui revient au même endroit est numérotée (`log#2`).

### 4.3 Interface

Le code d'un workflow est ordinaire (ADR 0023) : ses étapes sont des méthodes, et le reste s'importe de `@repo/workflow`.

```ts
// Une étape : une méthode décorée, sous son nom.
declare function Step(options?: StepMethodOptions): MethodDecorator;

// Les primitives : chacune trouve son run par un AsyncLocalStorage.
declare function step<T>(
  key: string,
  fn: (info: StepInfo) => Promise<T> | T,
  options?: StepOptions<T>,
): Promise<T>;
declare function sleep(duration: Duration, options?: { key?: string }): Promise<void>;
declare function waitFor<E extends EventRef>(
  event: E,
  options: { match?: Record<string, unknown>; timeout: Duration; key?: string },
): Promise<PayloadOf<E> | null>;
declare function emit<E extends EventRef>(event: E, payload: PayloadOf<E>): Promise<void>;
declare function group<T>(name: string, work: () => Promise<T>): Promise<T>;
declare function rollback(options?: { scope?: "group" | "run" }): Promise<void>;
declare function stepInfo(): StepInfo;
declare function stepAwareDb(db: Db): Db;
```

- `StepMethodOptions` : nombre de tentatives, backoff, exécution dans la transaction du checkpoint, `onFailure`, `undo` (la méthode qui la défait, section 4.7), `key`, et `input`, ce que le journal montre de ses arguments.
- `StepInfo` : la clé d'idempotence de l'étape, à transmettre aux appels externes, et le numéro de la tentative.
- `stepAwareDb(db)` : la base, ou la transaction du checkpoint à l'intérieur d'une étape transactionnelle.
- `group(nom, …)` : les clés de ce qu'il contient sont sous `nom`, un groupe par itération ; il borne aussi ce que `rollback()` défait.
- `emit` est une étape mémorisée implicite, de clé `emit:<événement>#<rang>` : un rejeu n'émet pas deux fois. Le rang compte les émissions du même endroit ; dans une étape, il compte celles de l'étape et la clé est sous la sienne. Dans une étape transactionnelle, l'émission part avec le checkpoint et n'a rien à mémoriser.
- Une valeur passe par un codec avant le journal : le JSON reste tel quel, `Date`, `BigInt` et `undefined` sont balisés. Une étape rend toujours la valeur telle que Postgres l'a stockée, décodée, y compris la première fois, pour que l'exécution initiale et le rejeu voient la même chose.
- Les primitives passent par le contexte interne du moteur, `ctx` (l'interface `WorkflowContext`), qui ne sort pas du moteur. Il a deux implémentations : synchrone (HTTP, une étape exécute simplement sa fonction) ou durable (chaque étape est enregistrée).
- `sleep` et `waitFor` qui attendent ne rendent jamais leur promesse : le runner rend le run, repris plus tard par le réveil, et rien ne reste en mémoire. Un `try` ou un `finally` autour d'eux ne voit donc rien passer.

Esquisse du cœur, dans le `ctx` interne :

```ts
async step<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const done = this.completed.get(id);        // chargé au démarrage du run
  if (done) return done.output as T;          // déjà exécutée : on renvoie le résultat stocké
  const output = await fn();
  await this.store.saveStep(this.runId, id, output);
  this.completed.set(id, { output });
  return output;
}
```

### 4.4 Garanties et mécanismes

- **Au moins une fois** pour les effets externes. Chaque étape reçoit une clé d'idempotence (`runId` + clé d'étape) à transmettre aux appels externes.
- **Exactement une fois** pour les étapes en base. L'écriture métier, le checkpoint et les événements émis partent dans la même transaction.
- **Bail par run** (`lease_owner`, `lease_until`), prolongé régulièrement par le worker.
- **Garde anti-zombie.** Chaque checkpoint vérifie dans sa transaction que le bail appartient toujours au worker ; sinon, l'écriture est abandonnée.
- **Une seule horloge.** Les décisions temporelles (bail, réveil, délais) se comparent à `clock_timestamp()` côté Postgres (`now()` reste figé au début de la transaction, plus vieux qu'un bail pour une étape longue), jamais à l'horloge du worker.
- **Dispatcher de l'outbox.** Réveillé par LISTEN/NOTIFY, avec un balayage périodique de secours, car une notification peut se perdre.
- **Tâche de rattrapage.** Réenfile les runs dont l'échéance est passée (`wake_at`) ou dont le bail a expiré. Si Valkey perd ses jobs, tout est repris depuis Postgres.

### 4.5 Périmètre de la v1

**Inclus :** étapes mémorisées, retries par étape avec backoff, `sleep`, `waitFor` avec délai, `emit`, journal du run (entrées, sorties, durée et erreur de chaque étape).

**Repoussé :** branches parallèles, sous-workflows, limites de concurrence, annulation, workflow de gestion d'erreurs, cron (BullMQ le gère déjà), outillage de versioning, purge des runs terminés et des émissions anciennes (section 5). La gestion des échecs par étape et par bloc est décrite en section 4.7. Fait depuis : un run à la fois par valeur (`oneAtATime`, ADR 0031).

### 4.6 Tests de robustesse (écrits avant le moteur)

1. Crash après l'exécution d'une étape mais avant son checkpoint : l'étape est rejouée avec la même clé d'idempotence, et une étape en base exécutée dans la transaction du checkpoint n'est jamais appliquée deux fois.
2. Crash pendant un `sleep` : le run se réveille à l'heure prévue après redémarrage.
3. Deux workers reprennent le même run en même temps : chaque étape n'est exécutée qu'une seule fois.
4. Worker zombie, dont le bail expire pendant une étape longue : ses écritures sont rejetées, et le run se termine correctement sur un autre worker.
5. Valkey vidé en pleine exécution : la tâche de rattrapage reprend tous les runs dus depuis Postgres.
6. Événement émis avant que le workflow n'atteigne `waitFor` : l'attente le consomme.
7. Deux `waitFor` successifs sur le même événement et une seule émission : seule la première attente est débloquée.
8. Dispatcher interrompu puis relancé : aucun run n'est créé en double.
9. `waitFor` qui expire : il renvoie `null` et le workflow continue.
10. Étape qui échoue deux fois puis réussit, avec trois tentatives autorisées : le run réussit. Tentatives épuisées : le run passe en échec.

### 4.7 Gestion des échecs

Tout est optionnel et se règle dans l'éditeur : l'utilisateur garde le contrôle complet. Sans réglage, le comportement ne change pas : une étape en échec définitif arrête le run, et rien n'est défait.

**Réglages d'une étape :**

| Réglage               | Choix                                                                                                    | Par défaut |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| `attempts`, `backoff` | Nombre d'essais et délai                                                                                 | 1 essai    |
| `onFailure`           | `fail` (arrêter le run), `skip` (continuer avec une valeur de repli), `steps` (exécuter d'autres étapes) | `fail`     |
| `undo`                | Aucun, ou des étapes qui défont celle-ci, avec leurs propres essais                                      | Aucun      |

`onFailure` concerne l'étape qui vient d'échouer : que fait-on maintenant ? `undo` concerne une étape qui a réussi : comment la défaire si quelque chose échoue plus tard ?

**Réglage du workflow :** si le run échoue, défaire automatiquement (par défaut) ou ne rien défaire : `rollbackOnFailure` dans son décorateur. Cela ne concerne que les étapes qui ont un `undo`.

**Un seul à la fois :** un workflow qui lit, décide puis écrit se trompe quand deux runs le font ensemble. `oneAtATime` dans son décorateur les fait passer l'un après l'autre, tous ou par la valeur d'un champ de l'entrée (ADR 0031).

**Deux blocs de plus**, au même niveau que `if` et la boucle :

- `try`, avec son `catch` et son `finally` : ceux de JavaScript. `onFailure` n'en est qu'un raccourci pour une seule étape.
- `rollback()`, dans un `catch`. Il défait par défaut les étapes du `group` le plus proche (`scope: "group"`), ou tout le run (`scope: "run"`).

```ts
// Trois essais, un délai de 1 s qui double, et une méthode qui la défait.
@Step({ attempts: 3, backoff: "1s", undo: "cancelLabel" })
async label(order: Order) {
  return httpRequest({ method: "POST", url, body: { order: order.id } });
}

// Appelée avec ce que label a rendu, puis ses arguments.
@Step({ attempts: 5 })
async cancelLabel(label: HttpResponse) {
  return httpRequest({ method: "DELETE", url: `${url}/${label.body.id}` });
}

// En échec, continuer avec une valeur de repli.
@Step({ onFailure: { action: "skip", value: null } })
async notify() {
  return httpRequest({ method: "POST", url: notifyUrl });
}

// Un bloc Essayer, ses parties « En cas d'échec » et « Toujours », dans un groupe.
await group("shipping", async () => {
  try {
    /* … */
  } catch {
    await rollback();
    await emit(shippingFailedEvent, { order_id: input.order_id });
  } finally {
    await emit(shippingDoneEvent, { order_id: input.order_id });
  }
});
```

**Règles du moteur :**

- Un crash ne déclenche jamais de rollback : le run reprend simplement. Seul un vrai échec compte.
- Les `undo` s'exécutent du plus récent au plus ancien, uniquement pour les étapes terminées.
- Un `undo` en échec après ses essais n'arrête pas les suivants. Le run finit en `failed`, et le journal montre l'`undo` raté.
- Un `undo` est une étape mémorisée : un `rollback` dans un `catch` suivi d'un échec du run ne défait rien deux fois.
- Si un `catch` gère l'échec, le run continue et rien n'est annulé automatiquement.
- `finally` s'exécute après le `try` et le `catch`, qu'ils aient réussi ou échoué, mais jamais lors d'une mise en pause ou d'un crash. Il passe avant le rollback automatique du run. S'il échoue, son erreur remplace la précédente, comme en JavaScript.
- Une étape ignorée prend le statut `skipped`, et sa valeur de repli est mémorisée pour que le rejeu voie la même.

**Dans le moteur :** `@Step` a `undo` et `onFailure`, `rollback` s'importe, et le décorateur du workflow a `rollbackOnFailure`. `undo` nomme la méthode qui défait l'étape : elle reçoit la sortie de l'étape, puis ses arguments, et ses étapes sont sous `undo:<clé>`. L'éditeur lit et écrit ces réglages dans le décorateur (section 3). `try`, `catch` et `finally` sont ceux de JavaScript : une pause est une promesse qui ne se résout jamais, donc elle ne passe ni par le `catch` ni par le `finally`, et `finally` ne s'exécute qu'à la vraie fin du bloc (ADR 0023). Les étapes de `undo`, de `catch` et de `finally` sont des étapes mémorisées ordinaires, avec leurs propres clés. Il n'y a ni nouvelle table ni migration : `status` est un `text` sans contrainte SQL.

**Limites :**

- Un `undo` peut s'exécuter plusieurs fois : il doit être idempotent.
- Une étape morte en plein travail a un effet inconnu : elle n'est pas défaite par défaut.
- Un événement déjà émis ne se rattrape pas, mais un `undo` peut en émettre un autre qui le compense.
- Un workflow HTTP tourne sans durabilité : un `undo` en cours est perdu si le processus meurt. L'éditeur l'autorise, avec un avertissement.

**Plus tard :** « relancer depuis une étape » et le skip manuel d'un opérateur (section 4.1) viendront avec l'inspection des runs, car ils doivent rouvrir un run terminé. Le gestionnaire d'erreurs au niveau du workflow et les notifications restent après la v1.

---

## 5. Schéma des tables

Schéma Postgres `wf`, dans la même base que les données de l'app : c'est ce qui permet de faire passer une étape en base et son checkpoint dans la même transaction. Identifiants en UUIDv7 (`uuidv7()` natif de Postgres 18), triés dans le temps.

### `workflows` — identité

| Colonne           | Type        | Contraintes / rôle                                  |
| ----------------- | ----------- | --------------------------------------------------- |
| `id`              | uuid        | PK, défaut `uuidv7()`                               |
| `slug`            | text        | unique                                              |
| `name`            | text        |                                                     |
| `enabled`         | boolean     | défaut `true` ; coupe un workflow sans le supprimer |
| `current_version` | int         | version qui reçoit les nouveaux runs                |
| `created_at`      | timestamptz | défaut `now()`                                      |
| `updated_at`      | timestamptz |                                                     |

### `workflow_versions` — versions déployées

| Colonne            | Type        | Contraintes / rôle                          |
| ------------------ | ----------- | ------------------------------------------- |
| `workflow_id`      | uuid        | PK (avec `version`), FK → `workflows.id`    |
| `version`          | int         | PK (avec `workflow_id`)                     |
| `definition`       | jsonb       | ce que le code dit de la version déployée   |
| `hash`             | text        | hash de ce contenu                          |
| `trigger_type`     | text        | `http`, `event`, `cron`, `table`, `discord` |
| `trigger_event_id` | uuid        | FK → `events.id`, nullable                  |
| `status`           | text        | `active`, `draining`, `retired`             |
| `created_at`       | timestamptz |                                             |

Dans l'app générée, cette table est un **miroir du code** : au démarrage, chaque application y écrit les versions de ses workflows durables. Elle y écrit aussi la version HTTP d'un workflow qui garde une version durable dans son code ; cette version devient la courante, et l'ancienne ne reçoit plus de nouveau run. Un workflow HTTP sans version durable n'y est pas : il s'exécute dans la requête. Le numéro de version vient du `version` du décorateur (section 3), pas du hash : une version déjà écrite reprend la définition, le hash et le déclencheur du code ; le hash est seulement gardé, pour l'outillage de versioning à venir. Personne n'y écrit à la main.

### `runs` — exécutions

| Colonne                 | Type        | Contraintes / rôle                                                                        |
| ----------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| `id`                    | uuid        | PK                                                                                        |
| `workflow_id`           | uuid        | FK → `workflows.id`                                                                       |
| `version`               | int         |                                                                                           |
| —                       | —           | FK composite (`workflow_id`, `version`) → `workflow_versions`                             |
| `status`                | text        | `pending`, `running`, `sleeping`, `waiting`, `paused`, `completed`, `failed`, `cancelled` |
| `input`                 | jsonb       |                                                                                           |
| `output`                | jsonb       |                                                                                           |
| `error`                 | jsonb       |                                                                                           |
| `trigger_occurrence_id` | uuid        | FK → `event_occurrences.id`, nullable ; l'émission qui a démarré le run                   |
| `idempotency_key`       | text        | unique, nullable                                                                          |
| `lease_owner`           | text        | nullable                                                                                  |
| `lease_until`           | timestamptz | nullable                                                                                  |
| `wake_at`               | timestamptz | prochaine échéance (sleep ou délai d'attente)                                             |
| `emissions_after`       | bigint      | nullable ; dernier `seq` d'émission à la création : les suivantes sont pour son `waitFor` |
| `created_at`            | timestamptz |                                                                                           |
| `finished_at`           | timestamptz | nullable                                                                                  |

### `steps` — journal

| Colonne                 | Type        | Contraintes / rôle                                              |
| ----------------------- | ----------- | --------------------------------------------------------------- |
| `run_id`                | uuid        | PK (avec `step_key`), FK → `runs.id`                            |
| `step_key`              | text        | PK ; chemin de l'étape (`notify[3].send-mail`)                  |
| `kind`                  | text        | `step`, `sleep`, `wait`                                         |
| `status`                | text        | `pending`, `running`, `completed`, `failed`, `skipped`          |
| `attempts`              | int         | défaut 0                                                        |
| `input`                 | jsonb       | entrées résolues, pour l'affichage                              |
| `output`                | jsonb       | taille plafonnée                                                |
| `error`                 | jsonb       |                                                                 |
| `wake_at`               | timestamptz | `sleep` : heure de réveil ; `wait` : délai                      |
| `event_id`              | uuid        | FK → `events.id` ; événement attendu (`wait`)                   |
| `match`                 | jsonb       | critère de corrélation (`wait`)                                 |
| `matched_occurrence_id` | uuid        | FK → `event_occurrences.id` ; émission qui a débloqué l'attente |
| `started_at`            | timestamptz |                                                                 |
| `finished_at`           | timestamptz |                                                                 |

Contrainte : unicité de (`run_id`, `matched_occurrence_id`) quand la colonne est renseignée. Une même émission ne peut débloquer qu'une seule attente d'un run.

### `events` — catalogue

| Colonne          | Type        | Contraintes / rôle                   |
| ---------------- | ----------- | ------------------------------------ |
| `id`             | uuid        | PK                                   |
| `name`           | text        | unique (`orders.created`)            |
| `source`         | text        | `table`, `http`, `discord`, `custom` |
| `payload_schema` | jsonb       | JSON Schema du payload               |
| `description`    | text        |                                      |
| `created_at`     | timestamptz |                                      |

### `event_occurrences` — émissions (outbox et historique)

| Colonne           | Type        | Contraintes / rôle                           |
| ----------------- | ----------- | -------------------------------------------- |
| `id`              | uuid        | PK                                           |
| `event_id`        | uuid        | FK → `events.id`                             |
| `payload`         | jsonb       |                                              |
| `source_run_id`   | uuid        | FK → `runs.id`, nullable                     |
| `source_step_key` | text        | nullable                                     |
| `seq`             | bigint      | identité ; l'ordre d'enregistrement          |
| `created_at`      | timestamptz |                                              |
| `dispatched_at`   | timestamptz | nul tant que l'émission n'est pas distribuée |

L'horloge de Postgres peut reculer : celle d'une machine virtuelle que son hôte remet à l'heure (sous Docker Desktop, près d'une seconde toutes les trente secondes environ). Une émission faite juste après un recul porterait alors un `created_at` antérieur à celui d'un run créé juste avant, et son `waitFor` la manquerait. « Depuis le début du run » se décide donc par l'ordre d'enregistrement : une émission compte pour un run si son `seq` dépasse le `emissions_after` du run, lu sur la séquence à sa création. Le propriétaire a validé cette colonne le 10 novembre 2026. Un run créé avant elle (`emissions_after` nul) garde la règle par `created_at`. Le délai d'une attente reste sur l'horloge : un recul peut faire accepter une émission en retard de sa durée, jamais en manquer une à temps.

La référence circulaire entre `runs` et `event_occurrences` est voulue. Pour permettre la purge, les références nullables vers une émission ou un run (`trigger_occurrence_id`, `matched_occurrence_id`, `source_run_id`) sont en `on delete set null`, et `steps.run_id` en `on delete cascade`.

### `instances` — les processus qui tournent

| Colonne       | Type        | Contraintes / rôle                                                         |
| ------------- | ----------- | -------------------------------------------------------------------------- |
| `id`          | uuid        | PK, l'identifiant de l'instance                                            |
| `app`         | text        | l'identifiant de l'application (`apps/<id>`)                               |
| `commit`      | text        | celui que le processus fait tourner (`APP_COMMIT`), nullable               |
| `description` | jsonb       | workflows, routes, émissions, attentes, événements et versions de son code |
| `started_at`  | timestamptz |                                                                            |
| `seen_at`     | timestamptz | son signe de vie, toutes les 10 s                                          |

Ajoutée par l'ADR 0022, validée par le propriétaire le 22 novembre 2026. Une application est en marche si l'une de ses instances a été vue il y a moins de 30 s ; une ligne qu'on n'a pas vue depuis 24 h est effacée. N'importe quelle API de l'environnement lit ainsi tout le projet, avec une seule clé.

### Index

| Table               | Index                                                                | Usage                          |
| ------------------- | -------------------------------------------------------------------- | ------------------------------ |
| `runs`              | `wake_at`, partiel où `status in ('pending', 'sleeping', 'waiting')` | tâche de rattrapage            |
| `runs`              | `lease_until`, partiel où `status = 'running'`                       | baux expirés                   |
| `runs`              | (`workflow_id`, `created_at desc`)                                   | liste des runs dans l'éditeur  |
| `runs`              | (`created_at desc`, `id desc`)                                       | runs de l'API d'administration |
| `runs`              | (`workflow_id`, `finished_at`), partiel où `status = 'failed'`       | échecs des 24 h                |
| `steps`             | `event_id`, partiel où `kind = 'wait' and status = 'pending'`        | attentes ouvertes              |
| `event_occurrences` | `created_at`, partiel où `dispatched_at is null`                     | file du dispatcher             |
| `event_occurrences` | (`event_id`, `seq`)                                                  | événements arrivés en avance   |
| `event_occurrences` | GIN sur `payload`                                                    | corrélation `payload @> match` |
| `workflow_versions` | `trigger_event_id`, partiel où `status = 'active'`                   | abonnements                    |

Un run est créé avec `wake_at = now()` : si son réveil n'atteint jamais Valkey, la tâche de rattrapage le reprend. Le réveil porte ce `wake_at` : si l'horloge de Postgres recule entre-temps, le worker prend quand même le run, tant que son `wake_at` n'a pas changé.

### Garde-fous

- Plafonner la taille des sorties d'étape (quelques centaines de Ko) : une sortie trop grosse fait échouer l'étape, sans troncature, car le rejeu relit cette valeur.
- Purger les runs terminés et les émissions anciennes, sinon `steps` et `event_occurrences` grossissent indéfiniment.

---

## 6. Événements

- **Catalogue.** Le générateur déclare automatiquement les événements de chaque table (`orders.created`, `orders.updated`, `orders.deleted`) ; l'utilisateur déclare ses événements custom dans l'éditeur. Le catalogue est synchronisé au démarrage de l'app : chaque application y déclare les événements qu'elle émet, attend ou qui démarrent ses workflows, et `createEngine` refuse un workflow dont l'application ne déclare pas l'événement qui le démarre.
- **Validation.** Chaque émission est validée contre son schéma (Zod côté code, copie JSON Schema stockée pour l'éditeur).
- **Triggers de table.** Un trigger Postgres écrit l'émission dans `event_occurrences` : même une modification faite à la main en SQL produit l'événement.
- **Dispatch.** Dans une même transaction, le dispatcher crée les runs des workflows abonnés (`idempotency_key` = identifiant de l'émission + workflow), complète les attentes correspondantes et renseigne `dispatched_at`.
- **Corrélation des attentes.** Filtre sur `event_id`, puis vérification que le payload contient le critère : `payload @> match`.
- **Événement arrivé en avance (décision par défaut).** `waitFor` consomme aussi les émissions correspondantes arrivées depuis le début du run. Chaque émission ne débloque qu'une seule attente par run.
- **Évolution des schémas de payload (v1).** Seul l'ajout de champs optionnels est autorisé, et le générateur le vérifie. Le vrai versioning des événements viendra plus tard.

---

## 7. Feuille de route

On construit de bas en haut : chaque couche sert de cible à celle du dessus.

**Phase 0 — le moteur (plus gros risque technique)**

1. Schéma Drizzle des six tables dans `packages/workflow` (`@repo/workflow`), migrations dans `packages/db/migrations` avec celles de l'app (ADR 0005).
2. Tests de robustesse (section 4.6), écrits avant le moteur.
3. Moteur minimal : `step`, `sleep`, `waitFor`, `emit`, runner avec bail et rejeu, dispatcher de l'outbox, tâche de rattrapage, jusqu'à ce que tous les tests passent.
4. Un workflow `create-order` écrit à la main dans une app Nest du template : déclencheur HTTP en synchrone, puis un workflow déclenché par l'événement qui suit.
5. Un visualiseur de runs simple (chronologie de la table `steps`) : outil de debug du moteur et première brique de l'éditeur.

**Phase 1 — le format de définition.** Spec Zod des documents dans `packages/definition` : app, tables, événements, workflows et blocs custom. Déclencheurs HTTP et événement pour commencer. Catalogue d'opérations court : `db.get`, `db.insert`, `db.update`, `if`, `loop`, `transaction`, `try`, `rollback`, `fail`, `emit`, `sleep`, `wait_for`, `http.request`, `code`, `custom`, avec les réglages d'échec de la section 4.7. `create-order` et `fulfill-order` en JSON doivent passer la validation. Ce format JSON a depuis été remplacé par le TypeScript (ADR 0019) ; ses schémas restent le modèle en mémoire de l'éditeur.

**Phase 2 — le générateur, backend uniquement.** Définition en entrée ; fonctions de workflow, schéma Drizzle des tables utilisateur et contrôleurs Nest en sortie, dans `packages/generator`. Critère : le code généré pour `create-order` est équivalent à celui écrit à la main en phase 0. Ensuite, la comparaison de versions (compatible ou cassant).

**Phase 2b — le monorepo complet.** Dans cet ordre :

1. Les modules dans le format, et le code rangé par module comme un projet écrit à la main ; `app.module.ts` et `schema.ts` sont générés. Fait.
2. Le template des monorepos générés et nos générateurs : le monorepo entier, sans `template-monorepo`. Fait : `packages/generator/base`, avec sa propre copie du moteur.
3. Plusieurs applications par projet, et les packages partagés. Fait : un document par application, le modèle d'API de la base copié pour chacune, un package par module dont plusieurs applications utilisent les événements ou les blocs. Le moteur de chaque application a sa file de réveil et ne prend que les runs de ses workflows ; les événements passent d'une application à l'autre par l'outbox.
4. La régénération par fusion à trois. Fait, en local (`generate`) : la plateforme garde la base, et fusionne fichier par fichier par `git merge-file`. Remplacé par l'ADR 0019 : le dépôt git est la référence, et il n'y a plus de régénération. La fusion à trois ne sert plus qu'à un brouillon parti d'un commit plus ancien. Depuis l'ADR 0030, le code de l'outil se met à jour dans un projet par une demande de fusion.

**Phase 3 — l'éditeur.** Le visualiseur de runs de la phase 0 (étape 5) devient son premier écran, puis l'éditeur de pile d'étapes. Le canevas, l'aperçu en direct et les autres cibles (bot, web, mobile) viennent après. Décidé avec le propriétaire : l'outil centralise les runs de tous les projets, qu'ils tournent en local ou sur un serveur. Chaque projet généré a une API d'administration (`/admin/v1`, une clé par API, décrite dans son OpenAPI), que le serveur de l'outil appelle pour chaque environnement du projet (son URL et sa clé, gardée chiffrée) ; un utilisateur qui quitte l'outil la garde pour ses propres outils. Pas de comptes tant que l'outil ne tourne que sur la machine du propriétaire ; l'éditeur parle français. Dans cet ordre :

1. L'API d'administration en lecture, dans les projets générés : les workflows, les runs, un run et ses étapes, une étape et ses valeurs. Fait.
2. Les projets et leurs environnements dans l'outil, puis le visualiseur centralisé. Fait : les tables `projects` et `environments`, la clé de chaque environnement scellée avec `ENVIRONMENT_KEYS_SECRET`, le relais vers `/admin/v1` avec un délai de 5 s et le contrat vérifié (424 et son problème quand l'environnement ne répond pas comme il faut) ; l'accueil, la page d'un projet et celle d'un run, en français, un run en cours relu toutes les 2 s. check-project fait passer les vraies réponses du projet témoin par le contrat de l'outil.

   La refonte de l'interface, décidée par le propriétaire le 10 novembre 2026 : une console sombre, la barre latérale et le panneau qui suit le clavier, au centre un vrai tableau de runs et sa barre de requête, les graphiques en accueil de chaque environnement ; ECharts pour les graphiques, une chronologie en SVG, CodeMirror 6 pour les valeurs. L'API d'administration reste en v1 et s'enrichit par révisions, que l'outil lit dans `GET /admin/v1/meta`. En lots :
   - Lot 1, fait : la console sur l'API d'aujourd'hui et la révision 1 (`meta`, les comptes des runs pas finis, le run complet avec le rôle et l'erreur de chaque étape, l'état du moteur, un pool à part en lecture seule avec un délai de 4 s, une 400 relayée en 400, les source maps des projets générés).
   - Lot « Console par application », décidé par le propriétaire le 11 novembre 2026, avant le lot 2 : la console rangée en Projet → Environnement → Applications, d'après la maquette hybride acceptée. Les applications se déclarent à la main dans l'outil, chacune avec son adresse et sa clé dans chaque environnement ; la révision 2 (`meta` dit quelle application répond, `GET /admin/v1/app` la décrit : ses workflows, leur déclencheur en mots, ce qu'ils émettent et attendent, ses événements, ce qu'elle sert ; le dernier échec et les retards de chaque workflow). Les runs restent une liste par environnement, lue par une seule API, et l'outil répartit les chiffres entre les applications. Puis le Tableau de bord, le Flux (un canevas façon MCD), Workflows, la page d'une application, les pages guidées et la suppression façon GitHub.
   - Lot 2, fait : la révision 3 (période, version, plusieurs statuts, durée, texte d'erreur, étape, tri, recherche dans l'entrée, et les facettes), la barre de requête, les facettes, les vues enregistrées par projet dans l'outil (ADR 0018).
   - Lot 3, fait : les statistiques (lancements par intervalle, percentiles de durée active ou totale, étapes, erreurs regroupées) et les graphiques. Les statistiques sont devenues la révision 8 (ADR 0026, 9 décembre 2026), la révision 4 étant prise par `meta.branch`.
   - Lot 4, fait : l'étape 3 ci-dessous, avec des garde-fous de production.

3. Fait (12 décembre 2026) : les actions : annuler, mettre en pause et reprendre, réessayer un run échoué depuis l'étape en échec, relancer avec la même entrée, activer et couper un workflow. Annuler ne défait rien ; une pause prend le statut `paused` (accepté par le propriétaire : `status` est un `text` sans contrainte, il n'y a pas de migration). Un run en cours finit son étape, puis s'arrête avant la suivante : la garde du worker vérifie son bail, et le statut ne l'arrête qu'avant l'étape suivante (ADR 0028, 12 décembre 2026, qui fixe aussi les refus et les garde-fous ; révision 10 de l'API d'administration).
4. Les runs posés sur la pile de leur workflow.

Les étapes suivantes ont été revues par l'ADR 0019 (13 novembre 2026), puis par l'ADR 0020 (15 novembre 2026), qui fixe :

- les quatre environnements ;
- l'exécuteur ;
- les suffixes de fichier ;
- les fonctions à la place des blocs ;
- le premier lot.

La maquette finale (60 écrans) passe avant le développement.

5. Le serveur d'exécution et le dépôt :
   - l'exécuteur et sa liste d'actions, l'image unique de l'outil (ADR 0021) ;
   - un projet sans dépôt distant (git local), ou l'URL et le jeton d'un dépôt ;
   - les branches par environnement, et les branches protégées ;
   - les brouillons, la fenêtre « Changements » et le commit ;
   - Dev redéployé dans l'exécuteur à chaque commit sur `dev`.
6. L'explorateur de tous les fichiers, et l'éditeur de code (CodeMirror, avec le serveur de langage de l'exécuteur).
7. Local lu par le navigateur, et le mode test sur Local (sur Dev aussi depuis le 9 décembre 2026). Puis les conventions du code allégées (section 3), l'index des éléments, l'organigramme et la pile, en lecture. Le cœur de l'éditeur : ce qu'une étape peut référencer, et les opérations permises à une place.
8. La modification visuelle : la réimpression, et ses tests d'aller-retour sur Boutique. La documentation d'un workflow (sa `description` en Markdown) s'y modifie, avec le même aperçu que la console (demandé par le propriétaire le 12 novembre 2026).
9. Les modifications sûres au déploiement :
   - `nocode check --env` ;
   - le statut « bloqué : version absente » ;
   - les refus restés ouverts : une route à paramètre qui en capte une autre, une colonne retirée qu'une ancienne version utilise.
10. Les fonctions et les appels de workflows, qui changent le moteur ; la page Base de données (données, MCD) et les événements de table.
11. Les routes d'API, demandées par le propriétaire le 8 décembre 2026, à la façon de Xano. Une route
    se crée et se modifie dans l'éditeur sans workflow, pour un `GET` ou un `PATCH` simple, et sans
    workflow à une seule étape pour la porter :
    - c'est une méthode du contrôleur de son module (`@Get(":id")`, `@Patch(":id")`), là où une route
      de workflow appelle `this.workflows.run(…)` ;
    - sa méthode et son chemin, ses paramètres de chemin, sa requête et son corps, validés par zod
      dans le tableau de champs de G3, puis sa réponse ;
    - son corps, ce sont des actions, comme une fonction : Lire, Insérer, Mettre à jour (la partie
      connue de Drizzle), un appel HTTP, et une action « Code » pour le reste ; pas d'étapes, car
      une route n'est pas durable et rien ne s'y rejoue ;
    - elle peut appeler une fonction, comme du code ordinaire hors d'un run ;
    - elle peut appeler un workflow : en lancer un sans attendre, par l'événement qui le déclenche, ou
      exécuter un workflow HTTP et rendre son résultat (`this.workflows.run`), puisqu'un workflow
      durable ne s'attend pas dans une requête (ADR 0019).

    À trancher avant de la construire :
    - qui peut l'appeler (une garde, une clé) ;
    - les réponses qu'elle dit d'elle-même : 404 quand la ligne lue manque, 400 pour un corps refusé.

    Ce que la console montre d'une route, qui n'a pas de run, est tranché par l'ADR 0027 : ses
    requêtes, ses erreurs et ses durées dans les Performances, ses lignes dans les Journaux.

12. Le projet minimal (ADR 0025), demandé par le propriétaire le 9 décembre 2026 : le socle seul à
    la création, puis les pièces (une API, la base de données, le moteur) apportées par le premier
    élément qui en a besoin, et retirées par l'utilisateur quand elles ne servent plus.
13. Plus tard :
    - GitHub et GitLab par leur API (PR, webhooks, branches protégées), avec l'historique ;
    - l'ouverture aux utilisateurs et leurs comptes ;
    - les valeurs d'env dans l'outil ;
    - les types de données ;
    - l'application de bureau ;
    - le connecteur MCP et l'assistant IA.

---

## 8. Décisions ouvertes

- **Événement arrivé en avance :** comportement de la section 6 (décision par défaut, à confirmer).
- **Nom de la table** `event_occurrences`.
- **Aperçu en direct :** infrastructure à concevoir.
- **Cible mobile :** à ajouter à la base des monorepos générés.
- **Gestion des erreurs de workflow** (gestionnaire d'erreurs, notifications) : après la v1. La gestion des échecs par étape et par bloc est décidée en section 4.7.
- **L'éditeur :**
  - le vocabulaire (« Défaire », « Pour défaire », « En cas d'échec », « Toujours »), que la maquette applique ;
  - le statut « bloqué » ;
  - Safari pour la lecture de Local (ADR 0020).

---

## 9. Prompt pour Claude Code

Avant de l'utiliser : copier ce document dans le repo de la plateforme, à l'emplacement `docs/nocode/conception.md`, puis coller le prompt ci-dessous dans Claude Code.

```text
Tu travailles dans le repo de ma plateforme no-code, créé à partir de mon template monorepo (pnpm, Turborepo, TypeScript, NestJS, Drizzle, PostgreSQL, Valkey/BullMQ, Vitest, oxlint/oxfmt).

Avant tout :
- Lis AGENTS.md, le README, docs/decisions/ et la structure de apps/, packages/ et tooling/, pour respecter les conventions existantes (packages @repo/*, presets tsconfig partagés, imports #src/*, versions déclarées dans le catalog pnpm).
- Lis ensuite docs/nocode/conception.md : c'est la source de vérité des décisions. S'il est absent, arrête-toi et demande-le-moi.
- Ne remets pas en cause les décisions du document (moteur maison, Postgres source de vérité, BullMQ uniquement pour le réveil, schéma des tables). Si tu vois un vrai problème, signale-le avant de coder au lieu de dévier.
- Ne change aucune version de dépendance sans me demander. Pour Drizzle et BullMQ, vérifie la syntaxe exacte de la version installée au lieu de la supposer.

Objectif : la phase 0 de la feuille de route (section 7), étapes 1 à 3. Il s'agit du moteur d'exécution durable, dans un nouveau package packages/workflow (@repo/workflow). Travaille en quatre étapes et arrête-toi pour revue à la fin de chacune.

Étape A — Plan
Explore le repo, puis propose-moi un plan court : arborescence du package, découpage en modules (store, runner, ctx, dispatcher, tâche de rattrapage, réveil via BullMQ), stratégie de test (base Postgres et Valkey de test, isolation entre tests, injection de pannes). Attends ma validation avant de coder.

Étape B — Schéma
Implémente en Drizzle les six tables de la section 5 dans le schéma Postgres `wf`, avec toutes les contraintes et tous les index listés :
- clés primaires composites ;
- sur runs, les deux clés étrangères qui se chevauchent (workflow_id seul, et la paire workflow_id + version) ;
- la référence circulaire voulue entre runs et event_occurrences ;
- les index partiels, le GIN sur event_occurrences.payload, l'unicité partielle de (run_id, matched_occurrence_id).
Identifiants avec uuidv7() natif de Postgres 18. Génère la migration et vérifie qu'elle s'applique sur une base vide.

Étape C — Tests de robustesse, avant le moteur
Écris avec Vitest, contre un vrai Postgres et un vrai Valkey, les dix scénarios de la section 4.6.
- Pour la plupart, utilise des points d'injection de pannes dans le runner : des hooks de test qui interrompent l'exécution à un endroit précis, par exemple juste avant l'écriture d'un checkpoint.
- Ajoute au moins un test qui lance des workers dans des processus enfants et les tue avec SIGKILL.
- Utilise des durées courtes (quelques centaines de millisecondes) plutôt qu'une horloge simulée, puisque les décisions temporelles se font avec now() côté Postgres.
À la fin de cette étape, les tests compilent et échouent.

Étape D — Moteur
Implémente le moteur selon la section 4 jusqu'à ce que tous les tests passent. Règles non négociables :
- Rejeu avec mémorisation : les clés d'étape sont des chemins, et un ctx est propre à chaque itération et à chaque branche.
- Toutes les décisions temporelles (bail, réveil, délais) se comparent à now() côté Postgres, jamais à l'horloge du worker.
- Chaque écriture de checkpoint vérifie dans sa transaction que le bail appartient toujours au worker ; sinon elle est abandonnée.
- Une étape peut s'exécuter dans la transaction de son checkpoint, avec les émissions qu'elle produit.
- BullMQ ne porte aucun état : si Valkey est vidé, la tâche de rattrapage reprend tout depuis Postgres.
- waitFor consomme aussi les émissions correspondantes arrivées depuis le début du run, et chaque émission ne débloque qu'une seule attente par run.
- Le dispatcher crée les runs, complète les attentes et renseigne dispatched_at dans une même transaction ; il est réveillé par LISTEN/NOTIFY, avec un balayage périodique de secours.
- Aucune dépendance à un moteur de workflow externe.
- Hors périmètre : branches parallèles, sous-workflows, limites de concurrence, annulation, gestionnaire d'erreurs, cron, outillage de versioning.

Les vérifications du repo (lint, format, typecheck) doivent passer à la fin de chaque étape.

Livrable final : un résumé de ce qui a été fait, les écarts éventuels par rapport au document de conception avec leur justification, et la liste des tests avec leur statut.
```
