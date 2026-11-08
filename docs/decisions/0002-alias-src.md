# 0002 — Alias `#src/*` dans les apps React

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Les alias internes passent par les subpath imports `#src/*` du `package.json`, sans extension.
TypeScript 7 ne complète pas l'extension d'une cible `imports` : il lui faut une cible exacte.
Vite, lui, complète l'extension d'une cible unique mais n'essaie que la première cible d'un
tableau. Dans une app Nest (que des `.ts`), `"#src/*": "./src/*.ts"` suffit. Dans une app React
(`.ts` et `.tsx`), aucune déclaration unique ne convient aux deux outils.

## Décision

- Apps Nest et packages : `"#src/*": "./src/*.ts"`.
- Apps React : `"#src/*": ["./src/*.ts", "./src/*.tsx"]` pour TypeScript, plus une ligne
  `resolve.alias` dans `vite.config.ts` qui reproduit `#src/` pour Vite.

## Conséquences

- Même convention partout : `#src/...`, sans extension. shadcn/ui la reconnaît et génère ses
  imports avec.
- Le mapping existe en deux endroits dans les apps React (`package.json` et `vite.config.ts`).
- Les fichiers non TypeScript (CSS) s'importent en relatif.
