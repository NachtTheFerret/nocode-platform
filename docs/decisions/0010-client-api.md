# 0010 — Contrat entre l'API et le front

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Le front génère son client avec orval depuis le document OpenAPI de l'API, pour qu'une route
modifiée casse sa compilation.

## Décision

- La tâche `openapi` de l'API produit `apps/api/openapi.json` en démarrant Nest en mode
  `preview` (sans base ni Valkey). Le fichier n'est pas versionné.
- `@repo/api` est une devDependency de `@repo/web`. La tâche `generate` du front dépend de
  `^openapi`, et son lint, typecheck, test et build dépendent de `generate`. Dans Docker,
  `turbo prune` embarque ainsi l'API dans le build du front.
- Les `operationId` sont les noms des méthodes des contrôleurs : ils doivent être uniques dans
  toute l'API et donnent leur nom aux hooks (`checkHealth` → `useCheckHealth`).
- L'URL de base vient de `VITE_API_URL` (t3-env) via l'option `baseUrl.runtime` d'orval ;
  `/api` par défaut, relayé par Caddy en production et par le proxy Vite en développement.
- Le client lève une erreur pour toute réponse autre que 2xx (`forceSuccessResponse`) et ses
  hooks renvoient directement le corps. Sans cela, une erreur 500 arrive comme une donnée
  dont TanStack Query ne voit pas l'échec, et une API injoignable s'affiche comme une liste
  vide (bug constaté dans la boutique de démonstration). Les erreurs 4xx ne sont pas
  relancées.

## Conséquences

- Le client et les handlers MSW sont toujours alignés sur l'API.
- Construire le front construit aussi l'API.
