# {{APP_NAME}}

An API in Python (FastAPI) of {{PROJECT_TITLE}}, a guest of the no-code tool: the tool builds
it, runs it in Dev and watches it, and the visual editor stays for the apps
in TypeScript.

- `pnpm dev` at the root starts it with the other apps, on `PORT` (`.env`). `uv sync` installs it.
- `src/app/main.py`: its routes. `src/app/database.py`: the tables of `packages/db`, read from
  Postgres (`tables().orders`); their migrations stay those of `packages/db`.
- `src/app/admin.py`: the admin API the tool reads, behind `ADMIN_API_KEY`: its meta and its log.
  It serves no runs: the workflows stay in the APIs in TypeScript, which it calls over HTTP.
- `uv run pytest`, `uv run ruff check`.
