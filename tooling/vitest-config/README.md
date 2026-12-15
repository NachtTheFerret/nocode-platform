# @repo/vitest-config

`defineNodeConfig(dir)`: the Vitest config of the packages and apps tested against real services. It
gives the tests the `.env` files of the folder and the environment of the process. Nest decorators
work without a plugin ([ADR 0008](../../docs/decisions/0008-vitest-et-decorateurs.md)).
