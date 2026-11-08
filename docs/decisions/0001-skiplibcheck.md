# 0001 — `skipLibCheck` dans le preset de base

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Les déclarations de Drizzle 1.0 RC importent les types de tous ses drivers, y compris des
dépendances optionnelles jamais installées ici (`mysql2`, `@electric-sql/pglite`). `tsc` échoue
alors dans tout package qui importe `drizzle-orm`. Le même genre d'erreur était apparu avec
`thread-stream` (dépendance de pino) face à `@types/node` 26.

## Décision

`skipLibCheck: true` dans `tooling/tsconfig/base.json`, comme le fait `tsc --init`.

## Conséquences

- Notre code reste vérifié intégralement ; seules les incohérences internes aux `.d.ts` des
  dépendances sont ignorées.
- Un `.d.ts` tiers cassé ne bloque plus le typecheck, mais il ne sera plus signalé non plus.
