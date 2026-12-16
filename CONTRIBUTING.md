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

## Licence of your work

The tool may not be redistributed, with one exception: you may publish a fork on GitHub to propose
your changes here. [LICENSING.md](LICENSING.md) has the details.

By contributing, you confirm that you have the right to give your work, and you grant NachtTheFerret
a perpetual, worldwide, non-exclusive, free and irrevocable right to use, modify, distribute and
sublicense it, under the licences of [LICENSING.md](LICENSING.md) or any other. You keep your
copyright. What you add to `packages/generator/base` is also under 0BSD for everyone, because it goes
into the projects of the users.
