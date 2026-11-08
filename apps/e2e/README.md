# @repo/e2e

Tests de bout en bout Playwright. Ils démarrent l'API compilée et `vite preview` du front, dont
le proxy joue le rôle de Caddy.

- `smoke.spec.ts` : la page charge et affiche l'état de l'API.

<!-- feature:auth -->

- `auth.spec.ts` : inscription, puis connexion à une page privée.

<!-- end feature:auth -->

`pnpm turbo run e2e` construit l'API et le front, puis lance les tests. Il faut que
l'infrastructure tourne (`pnpm infra:up`) et que Chromium soit installé, et arrêter `pnpm turbo
run dev` avant : les tests lancent leur propre API sur le port 3000.
