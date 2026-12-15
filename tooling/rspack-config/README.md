# @repo/rspack-config

`defineNestRspackConfig({ appDir, entry, copy })`: the Rspack config of the Nest apps, loaded by the
Nest CLI. It bundles the app and the `@repo/*` packages, leaves the rest external, and fails the
build if an external import is not a dependency of the app
([ADR 0004](../../docs/decisions/0004-dependances-des-apps-bundlees.md)). A `devDependency` does not
count: the production image, made by `pnpm deploy --prod`, does not have it.
