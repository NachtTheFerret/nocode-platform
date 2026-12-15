# 0007 — Postgres and Valkey in CI through the dev compose file

- Date: 3 November 2026
- Status: accepted

## Context

The CI needs Postgres and Valkey for the tests and the e2e. The `services:` of GitHub Actions start
before the checkout: they can neither build our Postgres image nor run the script that creates the
roles `app_rw` and `app_ro`.

## Decision

The CI starts the infrastructure with `pnpm infra:up`, as on a developer's machine. The passwords
come from `docker/.env`, copied from its example. The script of the roles is built into the Postgres
image (`docker/postgres/Dockerfile`) rather than mounted from the disk, so that it works with any
Docker daemon, remote ones included.

## Consequences

- The same roles and the same initialisation locally, in CI and in production.
- The database URLs come from the `.env` files copied from the examples, as locally: each package
  keeps its role (the bot, `app_ro`). A single URL in the environment of the job made the tests of
  the bot run with `app_rw`.
- `pnpm infra:up` rebuilds the image (`--build`); the cache makes it almost instant.
- The main job runs every task, and not the `--affected` of the starting document: that option goes
  package by package, and would skip the checks of the root (the markers of each file) as well as
  the tasks that read a file of another folder. All the tasks take about a minute there.
- Two separate jobs check what the main one does not see. `bootstrap` replays the quick start on a
  fresh clone, with the secrets the script generates and none from the job. `images` builds and
  starts the stack of `docker-compose.prod.yml`, then queries it through Caddy.
- The template has three more jobs, which disappear from the projects
  ([ADR 0012](0012-optional-features.md)):
  - `features` bootstraps the commit without any feature, with each one alone and with all of them,
    runs the full check and starts its production stack;
  - `features-later` checks that adding or removing a feature gives the files of a direct bootstrap;
  - `fresh-copy` replays "Use this template", then the bootstrap without options.
