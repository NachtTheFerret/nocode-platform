Migrations du projet, écrites par `pnpm --filter @repo/db db:generate`.

Une seule est écrite à la main, avec l'accord du propriétaire :
`20261111220350_applications-from-environments`, faite par `drizzle-kit generate --custom`, qui
déplace les environnements dans les applications (ADR 0017). Une autre ne s'écrit pas à la main
sans cet accord.
