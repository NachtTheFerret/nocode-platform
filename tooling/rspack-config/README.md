# @repo/rspack-config

`defineNestRspackConfig({ appDir, entry, copy })` : config Rspack des apps Nest, chargée par le
CLI Nest. Elle bundle l'app et les `@repo/*`, laisse le reste en externe, et fait échouer le
build si un import externe n'est pas une dépendance de l'app
([ADR 0004](../../docs/decisions/0004-dependances-des-apps-bundlees.md)). Une `devDependency`
ne compte pas : l'image de production, faite par `pnpm deploy --prod`, ne l'a pas.
