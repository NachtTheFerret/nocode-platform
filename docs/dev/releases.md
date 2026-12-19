# Releases

| Branch    | What it receives                               |
| --------- | ---------------------------------------------- |
| `dev`     | Every pull request, rebased                    |
| `staging` | A promotion of `dev`, decided by the owner     |
| `main`    | A promotion of `staging`, decided by the owner |

A promotion is a pull request between two of these branches. It contains no change of its own.

## Before a promotion

1. CI is green on the commit to promote.
2. `pnpm turbo run e2e` passes; `check-project` too if `packages/generator` or `packages/workflow`
   changed since the last one.
3. List the migrations it brings, and say which ones touch existing rows.
4. Say what changes for existing projects: a new `ADMIN_REVISION`, code of the tool to update.

## The release

Merging a promotion into `main` makes a release by itself (`.github/workflows/release.yml`): a tag
named by the day (`v2026.12.19`, then `v2026.12.19.2`), a GitHub Release whose notes list the
features, fixes, performance and documentation commits it brings, and the same section on top of
[CHANGELOG.md](../../CHANGELOG.md). Promotions are fast-forwards, so the changelog is committed to
`dev` and reaches `main` with the next promotion. The subject of each commit is a line of the
notes: write it for the people who use the tool.

## The image

The root `Dockerfile` makes one image that holds Caddy, the API, the execution server, PostgreSQL
and Valkey. `apps/supervisor` starts them, and everything that must be kept is in `/data`.

```bash
docker build -t nocode .
docker run --rm -p 127.0.0.1:8080:80 -v nocode-try:/data nocode
```

To publish it, with a GitHub token that has `write:packages`:

```bash
docker build -t ghcr.io/nachttheferret/nocode-platform .
docker login ghcr.io -u <login>
docker push ghcr.io/nachttheferret/nocode-platform
```

The first time, make the package public in its settings at GitHub.

## Migrations

The API applies the pending migrations when it starts, and there is no way back: make a copy of the
database before each update, as the [installation guide](../user/installation.md#update) says. A new
major version of PostgreSQL does not read the data of the one before: dump, then restore on a new
volume.

## Dependencies

All versions are in the catalog of `pnpm-workspace.yaml`. Renovate proposes the updates, at least a
day after their release. Drizzle stays on its `rc` channel until 1.0.
