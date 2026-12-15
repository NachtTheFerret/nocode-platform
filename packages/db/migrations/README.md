Migrations of the project, written by `pnpm --filter @repo/db db:generate`.

Only one is written by hand, with the owner's approval:
`20261111220350_applications-from-environments`, made by `drizzle-kit generate --custom`, which moves the
environments into the applications (ADR 0017). Another one must not be written by hand without that
approval.

A migration that deletes (`DROP`), changes a type or forces `NOT NULL` on existing rows fails
`src/migrations.test.ts` until it is listed there, with what keeps the existing data. The same reason goes
in the pull request.
