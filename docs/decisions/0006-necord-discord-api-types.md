# 0006 — `discord-api-types` 0.38 autorisé pour Necord

- Date : 3 novembre 2026
- Statut : acceptée, à revoir

## Contexte

Necord 7.1.1 demande `discord-api-types ^0.37.99` en peer dependency, alors que discord.js
14.28 dépend de `^0.38.50`. Pour un 0.x, `^0.37.99` exclut la 0.38.

## Décision

`discord-api-types` 0.38 (celle de discord.js) est installé, et
`peerDependencyRules.allowedVersions` l'autorise pour Necord seul.

## Conséquences

- Une seule version des types Discord, cohérente avec discord.js.
- Typecheck, tests et démarrage passent. Le comportement réel face à Discord reste à confirmer
  avec un vrai bot.
- À retirer dès qu'une version de Necord accepte la 0.38.
