# Contributing

Thank you for your interest. For anything larger than a small fix, open an issue first, so that we
agree on the idea before you write it.

1. Set up the repository with the [developer guide](docs/dev/README.md).
2. Branch from `dev`, and open your pull request to `dev`. `staging` and `main` only receive
   promotions. For an issue, name the branch `<type>/<number>-<topic>` (`feat/212-python-api`), and
   write `Closes #<number>` in the pull request.
3. Follow [AGENTS.md](AGENTS.md): it holds the rules of the code, the tests, the commits and the
   pull requests, for people and for coding agents alike.
4. Run `pnpm check` before you ask for a review, and `pnpm turbo run e2e` when you change the API
   contract, the routing or the interface.

## Issues

Issues have a type. An **Epic** is a goal of the [roadmap](https://github.com/orgs/neithly-com/projects),
made of **Features**, its sub-issues; a Feature is made of **Tasks**, one pull request each. A
**Bug** stands alone or under any of them. The forms of _New issue_ ask what each one needs.

The status of each issue follows its code through the branches, by itself: _In review_ when its pull
request is open, then _On dev_, _On staging_ and _Released_ as it is merged and promoted. A Released
issue is closed, and so is a parent once all its sub-issues are.

## Tests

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
