# 0004 — Dépendances des apps bundlées par Rspack

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Les apps Nest sont bundlées par Rspack : le code des packages `@repo/*` est intégré au bundle,
le reste des `node_modules` reste externe. Avec pnpm, une fois intégré au bundle, le code de
`@repo/queue` résout ses imports (`bullmq`, `ioredis`) depuis le dossier de l'app, où ils ne
sont visibles que si l'app les déclare elle-même.

## Décision

- Une app bundlée déclare, en plus de ses propres dépendances, chaque dépendance externe des
  packages `@repo/*` qu'elle importe.
- `@repo/rspack-config` fait échouer le build si un import externe n'est pas une dépendance de
  l'app, avec un message qui nomme le paquet.

## Conséquences

- Quelques dépendances dupliquées entre packages et apps ; le catalog garantit une seule
  version.
- Une dépendance manquante casse le build au lieu de casser le démarrage en production.
