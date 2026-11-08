# 0008 — Vitest et les décorateurs Nest, sans `unplugin-swc`

- Date : 3 novembre 2026
- Statut : acceptée, à surveiller

## Contexte

L'injection de dépendances de Nest repose sur les métadonnées de décorateurs
(`design:paramtypes`). Vitest transforme le code avec Vite 8 (Oxc), pas avec SWC.

## Décision

Pas d'`unplugin-swc` : Vite 8 émet les métadonnées dont Nest a besoin, et les tests e2e de
l'API passent sans lui.

## Conséquences

- Une dépendance et une config de moins.
- Une contre-épreuve a montré que ce comportement ne dépend pas du tsconfig : les métadonnées
  restent émises avec `emitDecoratorMetadata: false`. C'est un réglage par défaut de Vite/Oxc,
  à revérifier à chaque mise à jour majeure de Vite ou Vitest. Si les tests Nest se mettent à
  échouer sur l'injection, ajouter `unplugin-swc` dans `@repo/vitest-config`.
