# Contributing

Thank you for your interest. For anything larger than a small fix, open an issue first, so that we
agree on the idea before you write it.

1. Set up the repository with the [developer guide](docs/dev/README.md).
2. Branch from `dev`, and open your pull request to `dev`. `staging` and `main` only receive
   promotions.
3. Follow [AGENTS.md](AGENTS.md): it holds the rules of the code, the tests, the commits and the
   pull requests, for people and for coding agents alike.
4. Run `pnpm check` before you ask for a review, and `pnpm turbo run e2e` when you change the API
   contract, the routing or the interface.

A fix starts with the test that fails without it. Texts of the interface change in English and in
French together; the [translation guide](docs/dev/translations.md) explains how.

By contributing, you agree that your work is under the licences of
[LICENSING.md](LICENSING.md): AGPL-3.0 for the tool, 0BSD for the code that goes into generated
projects (`packages/generator/base`).
