# @repo/vitest-config

`defineNodeConfig(dir)`: the Vitest config of the packages and apps tested against real services. It
gives the tests the `.env` files of the folder and the environment of the process, with each
`DATABASE_URL*` pointed at the test database (`app` → `app_test`): tests never write to the dev data.
`testDatabaseUrl` (`@repo/vitest-config/database`) makes that change, for `db:migrate:test` too. Nest
decorators work without a plugin.
