# 0021. A single image to install the tool

Date: 15 November 2026. Status: accepted. Replaces, in ADR 0020, the section "The infrastructure":
the docker compose of the tool, the executor in a separate container, and the database of Dev in a
container apart.

## Context

ADR 0020 started the tool with docker compose: Caddy, the API, the tool's Postgres and Valkey, and
the executor, that is five containers, and seven with the database of Dev. The owner wants a simple
installation, like that of Appsmith: one image, one command, one volume.

## Decision

### One image, one command, one volume

```bash
docker run -d --name nocode -p 80:80 -p 443:443 -v nocode-data:/data \
  -e SITE_ADDRESS=tool.example.com ghcr.io/nachttheferret/nocode-platform
```

- **`SITE_ADDRESS`** is optional: without it, the tool answers in http on port 80. With a domain
  that points to the server, Caddy gets the HTTPS certificate.
- **Nothing else to fill in.** At the first start, the image generates its secrets in
  `/data/secrets.json`, readable by root alone: the passwords of Postgres and Valkey,
  `ENVIRONMENT_KEYS_SECRET` and `EXECUTOR_SECRET`.
- **`/data` keeps everything**: the database, Valkey, the repositories of the projects, the
  certificates and the secrets. It is the only thing to back up.

### What the image runs

| Process      | User       | Role                                                                                               |
| ------------ | ---------- | -------------------------------------------------------------------------------------------------- |
| Caddy        | `caddy`    | The site, `/api` relayed to the API; ports 80 and 443                                              |
| The API      | `nocode`   | The console, the projects; the only one to read the secrets of the tool                            |
| The executor | root       | The repository, install and checks of each project, and its Dev, as the system user of the project |
| Postgres     | `postgres` | The database of the tool, and one database per project for Dev                                     |
| Valkey       | `valkey`   | The wake-ups of the workflows of the tool, and those of Dev                                        |

- **A supervisor written for the tool**, a small Node program, starts these processes in order
  (Postgres and Valkey first), starts them again if they stop, and stops everything cleanly. No new
  dependency: neither s6-overlay nor supervisord. `tini` is process 1 and reaps the orphan
  processes.
- **The versions do not change.** The image starts from `postgres:18.6`. Valkey 9.1.3, Node 26.13.0
  and Caddy 2.11.7 are copied from their official images, at the versions of today's stack.

### The database of Dev

- **One Postgres database and one role per project**, in the same server as the database of the
  tool. The role of a project has neither the right to connect to the database of the tool nor that
  of creating roles.
- **One Valkey user per project**, limited by its rights (ACL) to the keys of its prefix.

### Isolation

- **The container boundary between the code of the projects and the tool disappears.** It is
  replaced by the system users (one per project), folders closed to the others, and the passwords of
  Postgres and Valkey, which the code of the projects cannot read.
- **This is an accepted limit** for a personal installation. The executor keeps its closed list of
  actions: it can go back to a container of its own, or give each project its own, when the tool
  opens to other users.

### Development and publication

- **`docker-compose.prod.yml` disappears**: there is only one way to install the tool.
- **`docker/compose.yaml` stays for development**: Postgres and Valkey in containers; the API, the
  site and the executor as Node processes. The Dev database of each project lives there in the same
  Postgres, as in the image.
- **Without a GitHub CI**, the image is built at the root of the repository
  (`docker build -t nocode .`), on the server or elsewhere, then pushed by hand to the GitHub
  registry.

## Consequences

- ADR 0020 refers here for the infrastructure; the design follows.
- `docs/user/installation.md` describes the single command.
- The order of batch 1 becomes: the single image, then Dev in the executor (PR 5b), then the
  language server (PR 5c).
- The tests of the image cover the first start, the generation of the secrets, the restart of a
  stopped process, and the isolation: from the code of a project, neither `/data/secrets.json`, nor
  the database of the tool, nor the Valkey keys of another project.
