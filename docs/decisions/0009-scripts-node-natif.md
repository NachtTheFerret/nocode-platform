# 0009 — Scripts TypeScript lancés par Node, sans `tsx`

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Le document de stack prévoit qu'un script lancé directement par Node passe par `tsx` ou soit
bundlé. Node 26 exécute nativement le TypeScript « effaçable » (type stripping).

## Décision

`scripts/bootstrap.ts`, `rspack.config.ts`, `drizzle.config.ts` et les configs de test sont
chargés directement par Node 26, sans `tsx`. Le code des apps Nest reste bundlé : les
décorateurs et leurs métadonnées ne sont pas du TypeScript effaçable.

## Conséquences

- Une dépendance de moins.
- Ces fichiers se limitent à la syntaxe effaçable (pas d'`enum`, pas de `namespace`, pas de
  décorateurs).
