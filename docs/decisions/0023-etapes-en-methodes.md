# 0023. Les étapes en méthodes : un workflow écrit en code ordinaire

Date : 22 novembre 2026. Statut : accepté. Change deux points de l'ADR 0016 (le `try`/`finally`
JavaScript, les clés tirées de `ctx`) et précise les fonctions de l'ADR 0020. L'analyse complète, avec
ses exemples et les problèmes prévus, est dans `docs/nocode/etapes-en-methodes.md`.

## Contexte

Un workflow s'écrit aujourd'hui avec `ctx` à chaque ligne : `ctx.step("reserve", async () => …,
{ transactional: true })`, `ctx.scope`, `ctx.try`, `ctx.db`, `ctx.emit`. Le propriétaire voudrait
retirer tout cela, écrire du code ordinaire, et que l'organigramme se construise sur ce code.

On ne peut pas retirer les étapes : ce sont elles qui rendent un workflow durable (ADR 0016).

- **Le rejeu** ne refait pas une étape terminée, il rend son résultat enregistré.
- **Une pause** rend le run sans rien garder en mémoire, puis le rejoue.
- **Les réglages** (essais, transaction, ce qui défait l'étape, ce qu'on fait d'un échec) s'accrochent
  à une étape.

Une étape par `await`, faite automatiquement, aurait des clés tirées de sa position dans le code, que
la moindre modification casserait. Et un nœud par expression rendrait l'organigramme illisible.

Ce qu'on peut changer, c'est la façon d'écrire une étape.

## Décision

### Une étape est une méthode

- **Une méthode décorée `@Step` est une étape.** Son nom est sa clé, ses réglages vont dans le
  décorateur, et ses arguments sont ce sur quoi elle travaille :

  ```ts
  @Step({ attempts: 3, backoff: "2s", undo: "refund" })
  async charge(order: Order) {
    return httpRequest({ method: "POST", url: "https://payments.example/charges", body: { order: order.id } });
  }
  ```

- **Les réglages sont ceux d'aujourd'hui** : `attempts`, `backoff`, `transactional`, `onFailure`,
  `undo`, `input`, plus `key`.
- **`undo` nomme la méthode qui défait l'étape.** Elle reçoit le résultat de l'étape, puis ses
  arguments. C'est une étape elle aussi, et ses clés restent sous `undo:<clé de l'étape>`.
- **Comment l'appel se comporte dépend d'où il est fait :**
  - pendant un run, l'appel devient une étape du runner actuel ;
  - à l'intérieur d'une autre étape, la méthode s'exécute comme du code ordinaire, qui fait partie de
    cette étape ;
  - hors d'un run, c'est une méthode ordinaire, qu'on teste comme telle.
- **L'enveloppe est liée à son instance** : `items.map(this.pick)` garde son `this`.
- **Une petite étape s'écrit sur place** avec `step(clé, fonction, réglages)`, importé :
  `const now = await step("now", () => new Date())`.

### `run(input)` est du code ordinaire

- **La classe `@Workflow` garde son décorateur, son module et l'injection de Nest.** Sa méthode devient
  `run(input)`, sans `ctx`.
- **On y écrit du code ordinaire** : variables, calculs, `if`, `for`, `try`, `catch`, `finally`, et des
  appels d'étapes.
- **La règle du rejeu ne change pas** : tout effet passe par une étape. Une date, un nombre aléatoire,
  une lecture en base ou un appel externe hors étape sont des erreurs que l'index signale.
- **Une classe de workflow ne garde aucun état sur `this`.** C'est un provider Nest, partagé par tous
  les runs : les données passent par les arguments et les résultats.

### Les autres primitives sont importées

`sleep`, `waitFor`, `emit`, `rollback`, `group`, `step` et `stepInfo` viennent de `@repo/workflow`.

- **Elles trouvent le run en cours** dans un `AsyncLocalStorage`, que le runner pose avant d'appeler
  `run(input)`.
- **`waitFor` et `emit` prennent la définition de l'événement** : son contenu est typé.
- **`stepInfo()` rend la clé d'idempotence et le numéro de l'essai** de l'étape en cours.
  `httpRequest` la lit seul.

### Les clés

1. **Le nom de la méthode, ou `key`.** `key` est une chaîne, ou une fonction des arguments :
   `@Step({ key: (item: Item) => item.product_id })`.
2. **Préfixé par le `group` en cours** : `pick[sku-1].reserveSlot`.
3. **Préfixé par le slug d'une fonction** : `invoices.send`.
4. **Une clé qui revient dans le même group est numérotée** : `log#2`, `log#3`. C'est le dernier
   recours, comme pour les émissions aujourd'hui.

Les clés de `sleep` et `waitFor` sont `sleep` et `wait:<événement>`, numérotées de même ; un nom se donne
avec `key`. Deux appels ne peuvent pas avoir la même clé, comme aujourd'hui.

### `try`, `catch` et `finally` ordinaires

- **Une pause n'est plus une exception.** `sleep` et `waitFor` rendent une promesse qui ne se résout
  jamais : le runner enregistre la pause, rend le run, et laisse tomber la fonction suspendue.
- **`catch` ne voit donc que les vrais échecs**, et **`finally` ne passe qu'à la vraie fin**, jamais à
  une pause ni à un crash. `ctx.try` disparaît.
- **Une erreur du moteur attrapée par un `catch` reste posée sur l'exécution** (clé en double, événement
  non déclaré, bail perdu). L'étape suivante la relance, et le run finit comme le moteur l'a décidé.
- **Le moteur refuse ce qu'il ne sait pas suivre** :
  - une étape qui commence pendant une autre (un appel sans `await`, `Promise.all`) ;
  - deux pauses à la fois ;
  - un appel qui arrive après la pause ou la fin du run.

### `group` et `rollback`

- **`group(nom, fonction)` nomme un bloc.** Il préfixe les clés de ce qu'il contient, et il remplace
  `ctx.scope`. Il marque où commencent les étapes que `rollback()` défera, et il devient un cadre dans
  l'organigramme.
- **`rollback()` s'utilise dans un `catch`.** Il défait les étapes du `group` le plus proche, ou tout le
  run hors de tout `group`. `rollback({ scope: "run" })` défait toujours tout le run.
- **Le moteur ne voit pas un `catch` ordinaire** : c'est l'index qui vérifie que `rollback` y est.

### La base

Le `Db` injecté dans un workflow ou une fonction suit le run en cours. Dans une étape
transactionnelle, il écrit dans la transaction de l'étape, avec ses émissions, comme `ctx.db`
aujourd'hui. Ailleurs, c'est la base ordinaire. `ctx.db` disparaît.

### Le journal montre les arguments

- **Les arguments d'une étape sont ce sur quoi elle travaille.** Le journal les montre par défaut
  (`steps.input`), sous la limite de taille qu'a l'option `input` aujourd'hui.
- **Les clés sensibles sont masquées** : `token`, `password`, `secret`, `apiKey`, `authorization`,
  à toute profondeur.
- **`@Step({ input: false })`** n'en montre rien. **`input: (order) => ({ id: order.id })`** choisit
  ce qui est montré.

### Les fonctions (ADR 0020)

- **Une fonction est une classe injectable décorée `@WorkflowFunction({ slug })`.** Ses méthodes `@Step`
  sont des étapes. Révision du 8 décembre 2026, par le propriétaire : chacune est l'étape du workflow
  qui l'appelle, et n'a que des actions. Une fonction n'a pas d'étapes à elle : une méthode `@Step`
  qu'une autre appelle s'exécute dans l'étape de celle-ci, comme du code ordinaire. Le décorateur
  garde son nom pour l'instant.
- **Un workflow l'injecte et l'appelle** : `await this.invoices.send(order)`, de clé `invoices.send`.
  Appelée depuis un workflow, une fonction compte pour une étape, comme le dit l'ADR 0020.

### Ce que l'index vérifie

Le lecteur (`@repo/element-index`) lit `run()` comme il lit aujourd'hui la fonction du workflow, avec
de nouveaux nœuds :

- une méthode `@Step` est une étape, avec ses réglages et sa méthode `undo` repliée dessous ;
- une fonction injectée est une étape de fonction ;
- `sleep`, `waitFor`, `emit`, `rollback` et `step` ont leurs nœuds ;
- `group`, `if`, `for` et `try` sont des cadres et des branches ;
- le reste est du code.

Un clic sur une étape ouvre sa méthode. L'index signale :

| Erreurs                                               | Avertissements                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| un effet hors étape dans `run()`                      | une étape appelée dans une étape                                                            |
| une écriture dans `this` d'une classe de workflow     | `instanceof` sur une erreur autour d'une étape (au rejeu, l'erreur n'est plus de sa classe) |
| une étape appelée sans `await`, ou dans `Promise.all` | une écriture en base dans une étape non transactionnelle                                    |
| un `undo` qui ne nomme pas une méthode `@Step`        | un appel HTTP dans une étape transactionnelle                                               |
| `rollback` hors d'un `catch`                          |                                                                                             |
| `@Step` sur autre chose qu'une méthode de la classe   |                                                                                             |

### Les versions (ADR 0022)

La comparaison faite au commit porte sur la suite des clés de chaque chemin de `run()`. Renommer une
méthode, ou ajouter un appel qui décale les numéros, est un changement cassant : l'outil crée la
version suivante. `@Step({ key: "charge" })` fige le nom d'une étape qu'on veut renommer.

### Ce qui ne change pas

- le moteur maison, le rejeu avec mémorisation ;
- Postgres source de vérité, BullMQ pour le seul réveil ;
- les six tables `wf` et leur schéma, et le format des clés dans le journal ;
- les garanties (au moins une fois, exactement une fois en base) ;
- `runSync` et les versions de l'ADR 0022.

`ctx` reste le mécanisme interne du runner : la nouvelle écriture est une couche au-dessus.

## Ce que cet ADR change dans les ADR 0016 et 0020

- **ADR 0016, « Gestion des échecs ».** « Un `try`/`finally` JavaScript ne convient pas » ne tient plus :
  la pause n'est plus une exception, donc `try`, `catch` et `finally` ordinaires remplacent `ctx.try`.
- **ADR 0016, « Exécution ».** Les clés restent des chemins, mais tirées du nom des méthodes et des
  `group`, et non d'un `ctx` par tour de boucle.
- **ADR 0020, les fonctions.** Une fonction est une classe `@WorkflowFunction` dont les méthodes `@Step`
  sont des étapes.

## Options écartées

- **Garder `ctx`.** Explicite, mais c'est le bruit qu'on veut quitter.
- **Des fonctions importées, les étapes restant des fonctions en argument.** Retire `ctx`, garde les
  fonctions imbriquées et les chaînes. On le garde pour les petites étapes (`step`).
- **Des directives compilées** (`"use step"`, comme Vercel Workflow). Il faudrait un plugin pour Rspack
  et pour le serveur de langage de l'éditeur, et le sens du code dépendrait d'une transformation
  invisible.
- **Une étape par `await`, automatique.** Des clés tirées de la position, et un rejeu non déterministe.
- **Des activités par proxy, comme Temporal.** Les réglages iraient au proxy, pas à chaque étape, et
  l'injection de Nest s'y prête mal.
- **Adopter DBOS**, dont l'écriture est la plus proche. Déjà écarté par l'ADR 0016 pour garder la
  maîtrise du modèle de runs.

## Conséquences

- **Quatre lots, dans cet ordre :**
  1. le moteur : le run dans un `AsyncLocalStorage`, `@Step` et les primitives importées, la pause par
     une promesse, `group` et `rollback`, le `Db` qui suit l'étape, les arguments dans le journal ;
  2. l'index et l'organigramme : les méthodes, les fonctions injectées, les vérifications ci-dessus ;
  3. le générateur, qui écrit des méthodes, puis check-project ;
  4. la démo, le README du moteur et la maquette V2-code.
- **Les tests du moteur passent à la nouvelle écriture**, plus des tests de :
  - la mémoire après des milliers de pauses ;
  - un `catch` qui attrape une erreur du moteur ;
  - l'erreur rejouée ;
  - la numérotation des clés ;
  - `rollback` dans un `group` ;
  - `runSync`.
    Les tests de torture restent la preuve des garanties.
- **Aucune compatibilité publique avec `ctx`.** Le projet n'a pas encore d'utilisateur ; le lecteur et
  le générateur ne connaissent que la nouvelle écriture.
- **Les décorateurs de méthode** sont ceux de Nest (legacy), déjà compilés par tsc et Rspack : aucune
  dépendance nouvelle.
- **Hors périmètre** :
  - les étapes en parallèle ;
  - suivre une étape définie dans une classe parente ou appelée depuis une fonction utilitaire ;
  - déclarer ses classes d'erreur au moteur pour les retrouver au rejeu.
