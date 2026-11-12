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
Éditeur visuel (SPA React)
        │
        ▼
Projet de l'utilisateur (définition JSON versionnée, validée par Zod)
  ├─ modules, imbriqués à volonté : données, événements, workflows
  └─ applications : API, web, bot… plusieurs du même type si besoin
        │
        ▼
Générateurs de la plateforme : un par type d'application, et les packages
        │
        ▼
Monorepo de l'utilisateur, autonome
  ├─ apps/<application>/   rangée par module, comme écrite à la main
  └─ packages/             ce que plusieurs applications partagent
```

- **Un projet, un monorepo.** Un projet de l'éditeur contient plusieurs applications, de types différents ou non : deux API, un front, un bot. Elles sont générées ensemble, dans le même monorepo.
- **Comme écrit à la main.** Pas de dossier `generated/` : le code est rangé par module (`apps/api/src/orders/`, `packages/db/src/tables/orders.ts`), et les fichiers d'assemblage (`app.module.ts`, `schema.ts`) sont générés eux aussi. Rien ne dépend de la plateforme : l'utilisateur télécharge le monorepo ou le pousse sur GitHub, et il vit sans elle.
- **Régénérer, c'est fusionner à trois.** La base est la dernière génération, que la plateforme garde (le contenu de chaque fichier généré) ; d'un côté la nouvelle, de l'autre le monorepo tel que l'utilisateur l'a laissé. Ce qu'il a modifié à la main est gardé, et un conflit s'affiche dans l'éditeur. C'est le mécanisme de `pnpm features update` du template. La base n'avance que quand le projet a pris le résultat : un résultat jamais fusionné ferait croire que l'utilisateur a défait la génération.
- **Un template à part pour les monorepos générés.** `template-monorepo` est celui des applications du propriétaire, pas de celles des utilisateurs : la plateforme a son propre template, qu'elle maîtrise entièrement.
- **Nos propres générateurs.** Un par type d'application (API Nest, web Vite, bot Necord, mobile Expo), plus les packages ; pas de `turbo gen`, pour contrôler exactement ce qui est écrit.
- **Packages partagés.** Ce qu'une seule application utilise reste chez elle. Ce que deux applications ou plus utilisent d'un module (événements, blocs) devient le package de ce module (`packages/orders-shipping` pour `orders/shipping`, `packages/shared` pour la racine). Les tables vont toutes dans `packages/db`, car la base est commune. Plus tard viendront les schémas qu'une API échange avec son front…
- **Modules simples à utiliser.** Les éléments se rangent en modules et sous-modules (`boutique/commandes`), et un module devient un dossier du code. Un élément sans module est à la racine : l'utilisateur n'a jamais à en créer pour avancer, l'éditeur range dans le module ouvert.
- **La plateforme ne contient aucune application d'utilisateur :** ni ses tables, ni son code, ni ses tests. Le code généré se vérifie dans un projet à part (`pnpm --filter @repo/generator check-project`).
- **Blocs custom :** une fonction écrite à la main devient un bloc réutilisable dans l'éditeur, avec un formulaire généré depuis son schéma Zod (`z.toJSONSchema`), et non depuis l'analyse des types TypeScript.

```ts
// apps/api/src/billing/blocks/send-invoice.ts, écrit à la main
export default defineBlock({
  name: "Envoyer une facture",
  input: z.object({ orderId: z.uuid(), email: z.email() }),
  output: z.object({ invoiceUrl: z.url() }),
  async run(ctx, input) {
    // ...
  },
});
```

- **Deux bases distinctes :** la base de la plateforme stocke les brouillons édités dans l'éditeur ; chaque app générée a sa propre base, avec un registre de ce qui est déployé.
- **Aperçu en direct (à concevoir) :** générer puis lancer le projet dans un conteneur de dev par projet (HMR Vite pour le front, mode watch de Nest pour l'API), affiché dans l'éditeur via une iframe.

### Ordre des cibles

1. Données, événements, workflows et API : le noyau, sans lequel aucune autre cible n'a de sens.
2. Bot Discord : petite surface d'interface, et le meilleur test du modèle d'événements avec une source externe.
3. Web : l'éditeur de pages (canevas, mise en page, responsive) est le morceau le plus cher du projet.
4. Mobile : Expo réutiliserait le savoir-faire React.

---

## 3. Modèle de workflow

- Un workflow = **un déclencheur** (HTTP, événement, cron, table, Discord…) + **des entrées** (schéma Zod) + **une pile d'étapes** avec blocs imbriqués (condition, boucle, `try`) + **une réponse** éventuelle.
- **Une pile dans chaque workflow, un graphe entre les workflows.** La pile se traduit presque ligne à ligne en TypeScript lisible. Le graphe sert seulement à visualiser quel événement déclenche quel workflow.
- **Un endpoint d'API est un workflow déclenché par HTTP.** Ses entrées Zod alimentent la spec OpenAPI et le client orval du template.
- **L'étape `emit`** fait le pont entre le synchrone (la requête HTTP) et l'asynchrone (les workflows qui réagissent ensuite).
- **Entrées d'étape :** un littéral, une référence (`{ "ref": "order.id" }`) choisie au sélecteur de l'éditeur, ou une expression TypeScript (`{ "expr": "…" }`), injectée telle quelle dans le code généré. La génération signale une expression qui ne se lit pas ; une erreur de type n'apparaît, pour l'instant, qu'au `typecheck` du projet.
- **Synchrone ou durable se déduit du déclencheur :** un workflow HTTP s'exécute dans la requête, tous les autres sont durables. `sleep` et `waitFor` sont refusés dès la validation dans un workflow HTTP.

### Format de la définition

Le format est défini par le package `packages/definition` : des schémas Zod et une validation de l'ensemble, partagés par l'éditeur et le générateur. L'exemple complet est dans `packages/definition/src/fixtures/boutique`.

Un document par élément, à la manière d'une table par fichier. Dans l'éditeur, c'est une ligne par élément dans la base de la plateforme ; ces fichiers servent à la génération et à l'export.

```
definition/
  project.json                  nom du projet, format_version, version
  apps/api.json                 une application par document : son type, ses modules, son port
  data/orders.json              une table par document
  events/order.created.json     un événement par document
  workflows/create-order.json   un workflow par document, avec sa pile d'étapes
  blocks/send-invoice.json      généré depuis le code d'un bloc custom, jamais écrit à la main
```

- **Noms en snake_case.** Clés, colonnes et étapes gardent leur nom dans le code généré et ses expressions : `input.product_id`. Le code écrit à la main reste en camelCase.
- **Identifiants stables.** Chaque bloc a un `id` qui ne change jamais, et un `label` pour l'affichage : renommer ne touche à rien d'autre.
- **Documentation.** Un workflow peut porter une `description` en Markdown (20 000 caractères au plus) : à quoi il sert, comment l'appeler. L'API générée la donne à sa route dans son OpenAPI et dans sa description d'administration ; la console la montre sur la page du workflow et de sa route.
- **Deux versions.** `format_version`, dans `project.json`, est la forme du JSON ; `version`, sur chaque document, compte ses publications.
- **Bloc `transaction`.** Ce qu'il contient part en une seule transaction : une commande et son événement, par exemple.
- **Les conditions en base ne sont pas des expressions.** `gte`, `increment` ou `decrement` sont exécutés par Postgres dans la requête : c'est ce qui départage deux écritures simultanées.
- **Les opérations déclarent leur sortie.** C'est ce qui permet au sélecteur de proposer `product.stock`.
- **Blocs custom.** Leur signature vient de `defineBlock` dans le code : `blocks/` en est une copie générée, pour que l'éditeur construise le formulaire sans exécuter le code du projet.
- **Validation en deux temps.** Zod vérifie chaque document seul, puis un contrôle sur l'ensemble vérifie les références, les `id`, la place de chaque opération et les routes.
- **Modules.** Chaque document a un `module` facultatif, un chemin en kebab-case comme `boutique/commandes` ; sans module, il est à la racine.
- **Applications.** Un projet a au moins une application, une API pour l'instant (`type: "api"`). Une application sert les modules qu'elle liste (`modules`), avec leurs sous-modules, sauf ceux qu'une autre liste : le plus précis l'emporte. Exactement une application n'en liste aucun : c'est la principale, qui sert la racine et le reste. Avec une seule application, rien à configurer. Chacune a son `port` (3000 par défaut), différent des autres. Un module n'est servi que par une application ; un workflow part d'un module, donc son application se déduit. Deux workflows d'une application ne répondent pas à la même méthode sur le même chemin.

### Exemple

Définition (`workflows/create-order.json`) :

```json
{
  "id": "create-order",
  "version": 1,
  "trigger": { "type": "http", "method": "POST", "path": "/orders" },
  "input": {
    "product_id": { "type": "uuid" },
    "quantity": { "type": "int", "min": 1 }
  },
  "steps": [
    {
      "id": "product",
      "op": "db.get",
      "table": "products",
      "where": { "id": { "ref": "input.product_id" } },
      "or_fail": { "status": 404, "message": "Unknown product" }
    },
    {
      "id": "check_stock",
      "op": "if",
      "cond": { "expr": "product.stock < input.quantity" },
      "then": [{ "id": "refuse", "op": "fail", "status": 409, "message": "Not enough stock" }]
    },
    {
      "id": "save",
      "op": "transaction",
      "steps": [
        {
          "id": "order",
          "op": "db.insert",
          "table": "orders",
          "values": {
            "product_id": { "ref": "product.id" },
            "quantity": { "ref": "input.quantity" }
          }
        },
        {
          "id": "announce",
          "op": "emit",
          "event": "order.created",
          "payload": {
            "order_id": { "ref": "order.id" },
            "product_id": { "ref": "order.product_id" },
            "quantity": { "ref": "order.quantity" }
          }
        }
      ]
    }
  ],
  "response": { "ref": "order" }
}
```

Code généré (esquisse) ; la version écrite à la main, sa cible, est restée dans la plateforme jusqu'à ce que le générateur l'égale, et se trouve dans son historique git :

```ts
// apps/api/src/orders/workflows/create-order.ts, généré
export const createOrderInput = z.object({ product_id: z.uuid(), quantity: z.int().min(1) });

@Workflow({
  slug: "create-order",
  version: 1,
  trigger: { type: "http" },
  input: createOrderInput,
})
export class CreateOrderWorkflow implements WorkflowRun<z.output<typeof createOrderInput>> {
  async run(ctx: WorkflowContext, input: z.output<typeof createOrderInput>) {
    const product = await ctx.step("product", async () => {
      const [productRow] = await ctx.db
        .select()
        .from(productsTable)
        .where(eq(productsTable.id, input.product_id))
        .limit(1);
      if (!productRow) {
        throw new WorkflowError(404, "Unknown product");
      }
      return productRow;
    });
    if (product.stock < input.quantity) {
      throw new WorkflowError(409, "Not enough stock");
    }
    const { order } = await ctx.step(
      "save",
      async () => {
        const [order] = await ctx.db
          .insert(ordersTable)
          .values({ product_id: product.id, quantity: input.quantity })
          .returning();
        await ctx.emit("order.created", {
          order_id: order.id,
          product_id: order.product_id,
          quantity: order.quantity,
        });
        return { order };
      },
      { transactional: true },
    );
    return order;
  }
}
```

Cette classe est un provider de son module Nest, et peut recevoir des services par injection. Autour d'elle, le générateur produit un contrôleur pour le déclencheur HTTP, qui la lance par `this.workflows.run(CreateOrderWorkflow, body)`. Un workflow déclenché par `order.created` devient un workflow durable exécuté par le moteur.

### Versioning des workflows

- Les identifiants d'étapes viennent de la définition : ils sont stables.
- Le générateur compare deux versions d'une définition étape par étape. Ajouter une étape en fin de workflow, ou changer un réglage, est compatible, sauf la condition d'un `if` ou les éléments d'une boucle : relus au rejeu, ils enverraient un run déjà passé par `then` dans `else` (une expression est journalisée, et peut devenir une autre expression). Supprimer, réordonner ou remplacer une étape, en ajouter une dans un bloc, changer son opération, sa table, son bloc ou son événement, lire après une transaction une valeur qu'elle ne rendait pas, ou changer le déclencheur est cassant. Un workflow qui était HTTP à la génération précédente n'a aucun run en cours : il ne change pas de version, même s'il devient durable.
- Un changement cassant d'un workflow durable crée une nouvelle version, qui garde le nom du workflow. L'ancienne reste dans le code à côté (`FulfillOrderWorkflowV1`, dans `fulfill-order.v1.ts`) pour les runs qui l'utilisent encore. La retirer quand plus aucun ne l'utilise (statuts `draining` puis `retired`) demande de lire la base du projet déployé : ce n'est pas encore fait.
- L'éditeur prévient l'utilisateur : « 3 exécutions en cours, cette modification crée une v2 ».
- La `version` de l'app numérote ses publications et reste informative : le versioning qui compte pour les runs se fait au niveau de chaque workflow.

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
- **Le déterminisme est garanti par construction.** Le générateur contrôle tout le code entre les étapes. Les expressions et les blocs custom s'exécutent dans un `ctx.step`. La date et l'aléatoire passent par `ctx`.
- **Les clés d'étape sont des chemins** (`notify[3].send-mail`, `check.then.fail`), grâce à un `ctx` propre à chaque itération et à chaque branche.

### 4.3 Interface

```ts
export interface WorkflowContext {
  readonly db: WorkflowDb;
  step<T>(id: string, fn: (info: StepInfo) => Promise<T>, opts?: StepOptions): Promise<T>;
  sleep(id: string, duration: Duration): Promise<void>;
  waitFor<T>(
    id: string,
    event: string,
    opts: { match?: Record<string, unknown>; timeout: Duration },
  ): Promise<T | null>;
  emit(event: string, payload: unknown): Promise<void>;
  scope(path: string): WorkflowContext;
  try<T>(id: string, block: TryBlock<T>): Promise<T>;
  rollback(options?: RollbackOptions): Promise<void>;
}
```

- `StepOptions` : nombre de tentatives, backoff, exécution dans la transaction du checkpoint, `onFailure` et `undo` (section 4.7).
- `StepInfo` : la clé d'idempotence de l'étape, à transmettre aux appels externes, et le numéro de la tentative.
- `db` : la base, ou la transaction du checkpoint à l'intérieur d'une étape transactionnelle.
- `scope(path)` : un `ctx` dont les clés sont sous `path`, un par itération et par branche.
- `emit` est une étape mémorisée implicite, de clé `emit:<événement>#<rang>` : un rejeu n'émet pas deux fois. Le rang compte les émissions du même `ctx` ; dans une étape, il compte celles de l'étape et la clé est sous la sienne. Dans une étape transactionnelle, l'émission part avec le checkpoint et n'a rien à mémoriser.
- Une valeur passe par un codec avant le journal : le JSON reste tel quel, `Date`, `BigInt` et `undefined` sont balisés. `step` rend toujours la valeur telle que Postgres l'a stockée, décodée, y compris la première fois, pour que l'exécution initiale et le rejeu voient la même chose.
- Le même code généré tourne avec deux implémentations de `ctx` : synchrone (HTTP, `step` exécute simplement la fonction) ou durable (chaque étape est enregistrée).
- `sleep` et `waitFor` arrêtent proprement l'exécution (exception interne `Suspend`). Le run est repris plus tard par le réveil, et rien ne reste en mémoire.

Esquisse du cœur :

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

**Repoussé :** branches parallèles, sous-workflows, limites de concurrence, annulation, workflow de gestion d'erreurs, cron (BullMQ le gère déjà), outillage de versioning, purge des runs terminés et des émissions anciennes (section 5). La gestion des échecs par étape et par bloc est décrite en section 4.7.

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

| Réglage     | Choix                                                                                                    | Par défaut |
| ----------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| `retry`     | Nombre d'essais et délai                                                                                 | 1 essai    |
| `onFailure` | `fail` (arrêter le run), `skip` (continuer avec une valeur de repli), `steps` (exécuter d'autres étapes) | `fail`     |
| `undo`      | Aucun, ou des étapes qui défont celle-ci, avec leurs propres essais                                      | Aucun      |

`onFailure` concerne l'étape qui vient d'échouer : que fait-on maintenant ? `undo` concerne une étape qui a réussi : comment la défaire si quelque chose échoue plus tard ?

**Réglage du workflow :** si le run échoue, annuler automatiquement (par défaut) ou ne rien annuler. Cela ne concerne que les étapes qui ont un `undo`.

**Deux blocs de plus**, au même niveau que `if` et la boucle :

- `try`, avec ses `steps`, son `catch` et son `finally`. `onFailure` n'en est qu'un raccourci pour une seule étape.
- `rollback`, dans un `catch`. Il défait par défaut les étapes de son bloc (`scope: "block"`), ou tout le run (`scope: "run"`).

```json
[
  {
    "id": "charge",
    "op": "http.request",
    "retry": { "attempts": 3, "backoff": "1s" },
    "undo": { "steps": [{ "op": "http.request" }], "attempts": 5 }
  },
  {
    "id": "notify",
    "op": "http.request",
    "on_failure": { "action": "skip", "value": null }
  },
  {
    "id": "shipping",
    "op": "try",
    "steps": [{ "op": "http.request" }],
    "catch": [
      { "op": "rollback", "scope": "block" },
      { "op": "emit", "event": "shipping.failed" }
    ],
    "finally": [{ "op": "emit", "event": "shipping.done" }]
  }
]
```

**Règles du moteur :**

- Un crash ne déclenche jamais de rollback : le run reprend simplement. Seul un vrai échec compte.
- Les `undo` s'exécutent du plus récent au plus ancien, uniquement pour les étapes terminées.
- Un `undo` en échec après ses essais n'arrête pas les suivants. Le run finit en `failed`, et le journal montre l'`undo` raté.
- Un `undo` est une étape mémorisée : un `rollback` dans un `catch` suivi d'un échec du run ne défait rien deux fois.
- Si un `catch` gère l'échec, le run continue et rien n'est annulé automatiquement.
- `finally` s'exécute après le `try` et le `catch`, qu'ils aient réussi ou échoué, mais jamais lors d'une mise en pause ou d'un crash. Il passe avant le rollback automatique du run. S'il échoue, son erreur remplace la précédente, comme en JavaScript.
- Une étape ignorée prend le statut `skipped`, et sa valeur de repli est mémorisée pour que le rejeu voie la même.

**Dans le moteur :** `StepOptions` a `undo` et `onFailure`, `ctx` a `try` et `rollback`, et `defineWorkflow` a `rollbackOnFailure`. Le moteur est implémenté, avec `undo` comme fonction qui reçoit un `ctx` et la sortie de l'étape ; le format JSON les a depuis la phase 1 (`retry`, `on_failure`, `undo`, `try`, `rollback`, `rollback_on_failure`) et le générateur les traduit ; l'éditeur viendra avec la phase 3. Un `try`/`finally` TypeScript généré tel quel ne convient pas : l'arrêt interne d'un `sleep` le traverserait, et `finally` s'exécuterait à chaque pause. `ctx.try` distingue une pause d'un échec, et délimite le bloc pour `rollback`. Les étapes de `undo`, de `catch` et de `finally` sont des étapes mémorisées ordinaires, avec leurs propres clés. Il n'y a ni nouvelle table ni migration : `status` est un `text` sans contrainte SQL.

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
| `definition`       | jsonb       | copie de la définition déployée             |
| `hash`             | text        | hash de la définition                       |
| `trigger_type`     | text        | `http`, `event`, `cron`, `table`, `discord` |
| `trigger_event_id` | uuid        | FK → `events.id`, nullable                  |
| `status`           | text        | `active`, `draining`, `retired`             |
| `created_at`       | timestamptz |                                             |

Dans l'app générée, cette table est un **miroir du code** : au démarrage, chaque application y écrit les versions de ses workflows durables. Elle y écrit aussi la version HTTP d'un workflow qui garde une version durable dans son code ; cette version devient la courante, et l'ancienne ne reçoit plus de nouveau run. Un workflow HTTP sans version durable n'y est pas : il s'exécute dans la requête. Le numéro de version vient du générateur (section 3), pas du hash : une version déjà écrite reprend la définition, le hash et le déclencheur du code ; le hash est seulement gardé, pour l'outillage de versioning à venir. Personne n'y écrit à la main.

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

**Phase 1 — le format de définition.** Spec Zod des documents dans `packages/definition` : app, tables, événements, workflows et blocs custom. Déclencheurs HTTP et événement pour commencer. Catalogue d'opérations court : `db.get`, `db.insert`, `db.update`, `if`, `loop`, `transaction`, `try`, `rollback`, `fail`, `emit`, `sleep`, `wait_for`, `http.request`, `code`, `custom`, avec les réglages d'échec de la section 4.7. `create-order` et `fulfill-order` en JSON doivent passer la validation.

**Phase 2 — le générateur, backend uniquement.** Définition en entrée ; fonctions de workflow, schéma Drizzle des tables utilisateur et contrôleurs Nest en sortie, dans `packages/generator`. Critère : le code généré pour `create-order` est équivalent à celui écrit à la main en phase 0. Ensuite, la comparaison de versions (compatible ou cassant).

**Phase 2b — le monorepo complet.** Dans cet ordre :

1. Les modules dans le format, et le code rangé par module comme un projet écrit à la main ; `app.module.ts` et `schema.ts` sont générés. Fait.
2. Le template des monorepos générés et nos générateurs : le monorepo entier, sans `template-monorepo`. Fait : `packages/generator/base`, avec sa propre copie du moteur.
3. Plusieurs applications par projet, et les packages partagés. Fait : un document par application, le modèle d'API de la base copié pour chacune, un package par module dont plusieurs applications utilisent les événements ou les blocs. Le moteur de chaque application a sa file de réveil et ne prend que les runs de ses workflows ; les événements passent d'une application à l'autre par l'outbox.
4. La régénération par fusion à trois. Fait, en local (`generate`) : la plateforme garde la base, et fusionne fichier par fichier par `git merge-file`. À venir avec l'éditeur : afficher les conflits, et livrer une génération par une PR sur GitHub, la base avançant à sa fusion.

**Phase 3 — l'éditeur.** Le visualiseur de runs de la phase 0 (étape 5) devient son premier écran, puis l'éditeur de pile d'étapes. Le canevas, l'aperçu en direct et les autres cibles (bot, web, mobile) viennent après. Décidé avec le propriétaire : l'outil centralise les runs de tous les projets, qu'ils tournent en local ou sur un serveur. Chaque projet généré a une API d'administration (`/admin/v1`, une clé par API, décrite dans son OpenAPI), que le serveur de l'outil appelle pour chaque environnement du projet (son URL et sa clé, gardée chiffrée) ; un utilisateur qui quitte l'outil la garde pour ses propres outils. Pas de comptes tant que l'outil ne tourne que sur la machine du propriétaire ; l'éditeur parle français. Dans cet ordre :

1. L'API d'administration en lecture, dans les projets générés : les workflows, les runs, un run et ses étapes, une étape et ses valeurs. Fait.
2. Les projets et leurs environnements dans l'outil, puis le visualiseur centralisé. Fait : les tables `projects` et `environments`, la clé de chaque environnement scellée avec `ENVIRONMENT_KEYS_SECRET`, le relais vers `/admin/v1` avec un délai de 5 s et le contrat vérifié (502 et son problème quand l'environnement ne répond pas comme il faut) ; l'accueil, la page d'un projet et celle d'un run, en français, un run en cours relu toutes les 2 s. check-project fait passer les vraies réponses du projet témoin par le contrat de l'outil.

   La refonte de l'interface, décidée par le propriétaire le 10 novembre 2026 : une console sombre, la barre latérale et le panneau qui suit le clavier, au centre un vrai tableau de runs et sa barre de requête, les graphiques en accueil de chaque environnement ; ECharts pour les graphiques, une chronologie en SVG, CodeMirror 6 pour les valeurs. L'API d'administration reste en v1 et s'enrichit par révisions, que l'outil lit dans `GET /admin/v1/meta`. En lots :
   - Lot 1, fait : la console sur l'API d'aujourd'hui et la révision 1 (`meta`, les comptes des runs pas finis, le run complet avec le rôle et l'erreur de chaque étape, l'état du moteur, un pool à part en lecture seule avec un délai de 4 s, une 400 relayée en 400, les source maps des projets générés).
   - Lot « Console par application », décidé par le propriétaire le 11 novembre 2026, avant le lot 2 : la console rangée en Projet → Environnement → Applications, d'après la maquette hybride acceptée. Les applications se déclarent à la main dans l'outil, chacune avec son adresse et sa clé dans chaque environnement ; la révision 2 (`meta` dit quelle application répond, `GET /admin/v1/app` la décrit : ses workflows, leur déclencheur en mots, ce qu'ils émettent et attendent, ses événements, ce qu'elle sert ; le dernier échec et les retards de chaque workflow). Les runs restent une liste par environnement, lue par une seule API, et l'outil répartit les chiffres entre les applications. Puis le Tableau de bord, le Flux (un canevas façon MCD), Workflows, la page d'une application, les pages guidées et la suppression façon GitHub.
   - Lot 2 : la révision 3 (période, version, plusieurs statuts, durée, texte d'erreur, étape, tri, recherche dans l'entrée, et les facettes), la barre de requête, les facettes, les vues enregistrées par projet dans l'outil (ADR 0018).
   - Lot 3 : la révision 4 (lancements par intervalle, percentiles de durée active ou totale, étapes, erreurs regroupées) et les graphiques.
   - Lot 4 : l'étape 3 ci-dessous, avec des garde-fous de production.

3. Les actions : annuler, mettre en pause et reprendre, réessayer un run échoué depuis l'étape en échec, relancer avec la même entrée, activer et couper un workflow. Annuler ne défait rien ; une pause prend le statut `paused` (accepté par le propriétaire : `status` est un `text` sans contrainte, il n'y a pas de migration). Un run en cours s'arrête à sa prochaine étape, puisque chaque écriture d'un worker vérifie son bail et le statut `running`.
4. Les runs posés sur la pile de leur définition.
5. Générer depuis l'outil, en local, par la CLI.
6. Le cœur de l'éditeur dans le format : ce qu'une étape peut référencer, les opérations permises à une place.
7. L'éditeur de pile. La documentation d'un workflow (sa `description` en Markdown) s'y modifie depuis le site, avec le même aperçu que la console, et part dans la définition (demandé par le propriétaire le 12 novembre 2026).
8. Les modifications sûres : l'avertissement d'une nouvelle version, et les refus restés ouverts (une route à paramètre qui en capte une autre, une colonne retirée qu'une ancienne version utilise).
9. L'ouverture aux utilisateurs : comptes, génération sur le serveur, zip.
10. La mise à jour par une PR GitHub, et les conflits dans l'éditeur.

---

## 8. Décisions ouvertes

- **Événement arrivé en avance :** comportement de la section 6 (décision par défaut, à confirmer).
- **Nom de la table** `event_occurrences`.
- **Aperçu en direct :** infrastructure à concevoir.
- **Cible mobile :** à ajouter au template des monorepos générés.
- **Gestion des erreurs de workflow** (gestionnaire d'erreurs, notifications) : après la v1. La gestion des échecs par étape et par bloc est décidée en section 4.7.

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
