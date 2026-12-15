# Installation

The tool is one Docker image and one volume. The image holds the console, the API, the execution
server, PostgreSQL and Valkey.

## Before you start

The tool has no accounts. Whoever reaches its address sees the projects, reads their code and
commits to their repositories. Do not open it to the whole internet: reach it through a VPN
(Tailscale, WireGuard) with ports 80 and 443 closed to the outside, or put an access proxy in front
of it.

## 1. Prepare the server

Install [Docker Engine](https://docs.docker.com/engine/install/). Then, two settings worth making:

- Docker does not rotate the logs of containers by default. Put `{"log-driver": "local"}` in
  `/etc/docker/daemon.json`, then run `sudo systemctl restart docker`.
- Valkey needs Linux not to refuse it memory when it saves. Put `vm.overcommit_memory = 1` in
  `/etc/sysctl.d/valkey.conf`, then run `sudo sysctl --system`.

## 2. Start the tool

The image is not published yet: build it from the repository. It takes a few minutes.

```bash
git clone https://github.com/NachtTheFerret/nocode-platform.git
cd nocode-platform
docker build -t nocode .
docker run -d --name nocode --restart unless-stopped \
  -p 80:80 -p 443:443 -v nocode-data:/data \
  -e SITE_ADDRESS=tool.example.com \
  nocode
```

On your own machine, without a domain, replace the `docker run` by this one, then open
<http://localhost:8080>:

```bash
docker run -d --name nocode --restart unless-stopped \
  -p 127.0.0.1:8080:80 -v nocode-data:/data nocode
```

### Settings

None is required. At its first start, the tool makes its secrets and its database.

| Variable                | Effect                                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_ADDRESS`          | The domain of the tool, which points to the server. Caddy gets its HTTPS certificate. Without it, the tool responds over http on port 80                                |
| `ALLOWED_HOSTS`         | Other names the tool responds to, separated by commas, such as the name of the server in your VPN. It refuses a page served under any other name, against DNS rebinding |
| `ENVIRONMENT_ADDRESSES` | `public`: the tool only connects to environments on the internet, never to the server or its network. `any` by default                                                  |
| `LOG_LEVEL`             | The level of the logs: `info` by default                                                                                                                                |

Behind a platform that already holds ports 80 and 443 (Coolify, Dokploy…), leave `SITE_ADDRESS` out,
send the platform to port 80 of the container, and put the domain in `ALLOWED_HOSTS`. The platform
takes care of HTTPS.

## 3. Check

```bash
docker ps
docker logs nocode
```

The container is `healthy` once the API responds. Then make [your first project](first-project.md).

## What runs in the container

| Process          | User       | Role                                                          |
| ---------------- | ---------- | ------------------------------------------------------------- |
| Caddy            | `caddy`    | The site, and `/api`; the only one reachable from outside     |
| API              | `nocode`   | Projects; the only one to read the secrets of the tool        |
| Execution server | root       | Repositories, checks and Dev, each as the user of its project |
| PostgreSQL       | `postgres` | The database of the tool, and one per project for Dev         |
| Valkey           | `valkey`   | Wakes up the workflows of Dev                                 |

## Update

The new version migrates the database as it starts, and cannot go back. Copy the database first:

```bash
docker exec -u postgres nocode pg_dump -Fc nocode > before.dump
git pull
docker build -t nocode .
docker rm -f nocode
```

Then run the same `docker run` as at the start. The volume `nocode-data` keeps everything.

## Back up

`nocode-data` is the only thing to back up: the database, the repositories (the only copy of the
code of a project without a remote), the certificates and the secrets. With the tool stopped, and
without what it can make again:

```bash
docker stop nocode
docker run --rm -v nocode-data:/data -v "$PWD":/backup debian:trixie-slim \
  tar czf /backup/nocode-data.tar.gz \
  --exclude='./workspaces/*/work' --exclude='./workspaces/*/.pnpm-store' \
  --exclude='./workspaces/*/.cache' --exclude='./workspaces/*/.local' -C /data .
docker start nocode
```

To restore it, on an empty volume, with the tool stopped:

```bash
docker run --rm -v nocode-data:/data -v "$PWD":/backup debian:trixie-slim \
  tar xzpf /backup/nocode-data.tar.gz --numeric-owner -C /data
```

The backup holds your secrets: keep it where you would keep passwords. If you only copy the
database, also copy `/data/secrets.json`, without which no saved key can be opened again:

```bash
docker exec nocode cat /data/secrets.json
```
