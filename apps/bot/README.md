# @repo/bot

Bot Discord : Necord 7 sur discord.js 14, construit comme l'API (CLI Nest et Rspack).

- Pas de commande au départ. Une commande lit la base avec le rôle en lecture seule
  (`app_ro`), et demande ses écritures à l'API par un job (`defineJob` de `@repo/queue`) : le
  bot n'écrit jamais en base.
- `/health` (port 3001) : Postgres, Valkey et connexion Discord.
- Une commande qui échoue est journalisée par `ClientErrors` ; sans cet écouteur, discord.js
  arrêterait le processus. Discord refuse les réponses de plus de 2 000 caractères : les
  listes passent par `fitLines` et `shorten` (`src/reply.ts`).
- `DISCORD_DEV_GUILD_ID` limite les commandes à un serveur de test, où elles se mettent à jour
  immédiatement.

Pour le lancer : créer une application et un bot sur le portail développeurs de Discord,
l'inviter sur un serveur, puis renseigner `DISCORD_TOKEN` dans `.env`. Voir
[ADR 0006](../../docs/decisions/0006-necord-discord-api-types.md) pour la version de
`discord-api-types`.
