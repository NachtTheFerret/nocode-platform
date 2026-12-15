# 0024. The data of a project, read and written through its admin API

Date: 8 December 2026. Status: accepted (batch 9 of the big test, board F-base-de-donnees). Adds
revisions 6, 7 and 15 of the admin API (`docs/nocode/design.md`, section 7, stage 10).

## Context

The Database page of an environment only shows the engine. The big test asks for three tabs: Data (a
grid per table, filters, a row as a form or in JSON, create, edit, delete), Schema (the tables and
their relations) and Engine (today's page).

The tool never touches the database of a project: it reads its admin API (`/admin/v1`), with the key
of each environment, and Local from the browser (ADR 0020). Until now, that API only reads, on a
read-only pool.

## Decision

### Revision 6: `tables`

- **The tables are those of the code**, which `@repo/db` exports, of the `public` schema only: those
  of the engine (`wf`) are read through the runs, never as rows. A table the code does not declare
  does not exist for the API; neither does a column.
- `GET /admin/v1/tables` describes each table: its columns (name, Postgres type, `NOT NULL`, default
  value, primary key), its primary key, its foreign keys. And says whether writing is open.
- `GET /admin/v1/tables/:table/rows` reads a page (50 rows, 100 at most), sorted by a column then by
  the primary key, with filters (equal, different, less, greater, contains, empty, filled), and the
  number of rows they keep.
- `POST`, `PATCH` and `DELETE` on the same address add a row, change the one a key names, delete
  those that keys name (100 at most). A table without a primary key is read only.
- **Each value is a parameter** converted to the type of its column by Postgres (`$1::uuid`): a
  value is written as in SQL, and a wrong value, a foreign key or a `NOT NULL` are refused in the
  words of Postgres (400). The names come from the code, never from the client.
- **The writes have a pool of their own** (2 connections, 4 s), beside the read-only pool.

### Revision 7: `tables.values`

Added the same day, for the specialised fields of the form of a row (P15 of the big test): a column
whose values the code lists gives them in `values`, and the console enters it through a drop-down
list. The code lists them in two ways: a `pgEnum`, which Postgres keeps and checks, or a
`text({ enum })`, as the generator writes a list of a definition, which only the code knows. For the
second, the admin API does not check a written value: Postgres accepts it, like any text. A project
of revision 6 does not give `values`: the console then enters these columns as text, without asking
it for anything more.

### Revision 15: `rows.in`, `rows.batch`, `tables.onDelete`

Added on 14 December 2026 for the Data tab (gardening test of 13 December, J9 to J11):

- **`rows.in`**: a filter `in`, whose value is a list of 1 to 100 values, each read in the type of
  the column. The console thus reads in one request the rows that a page of another table points to
  (the name of a customer beside their identifier), and counts those that point to rows about to be
  deleted.
- **`tables.onDelete`**: each foreign key says what deleting the row it points to does to its rows,
  as the code declares it (`cascade`, `set null`…, `no action` when it says nothing). The console
  says so before deleting.
- **`rows.batch`**: `POST /admin/v1/tables/:table/rows/batch` adds 1 to 100 rows, all or none, in a
  transaction. One statement per row, so that the refusal says which one ("Row 3: …"): a single
  statement of several rows would not say it.

A project from before revision 15: the tool refuses these requests (424 `outdated`) without sending
them to it, and the console does without them: the identifiers without the name of their row, a
deletion without a count, and adding in batch says to generate the project again.

### Who can write

- **In the project:** writing is open in development, and closed in production, unless
  `ADMIN_DATA_WRITES=on` opens it (`off` closes it everywhere). Closed, it answers 403. The executor
  opens it for Dev, which runs in production mode.
- **In the tool:** a protected environment is read only ("Read only: protected environment"), even
  if its project opens writing: the API of the tool refuses.

### Outside this decision

The table events (`orders.inserted`…), which the board shows under the grid: they change the engine,
and come with stage 10 of the roadmap.

## Consequences

- The admin key of an environment where writing is open writes its data: keep it like a password of
  the database.
- A project of revision 5 or less has no Data or Schema tabs: the page says to update it.
