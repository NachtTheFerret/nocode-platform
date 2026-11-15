# Installer l'outil sur un serveur Debian

L'outil se lance avec `docker-compose.prod.yml` (ADR 0020) :

| Service    | Rôle                                                                    |
| ---------- | ----------------------------------------------------------------------- |
| `web`      | Caddy : le site, et le relais de `/api` ; le seul port ouvert, en HTTPS |
| `api`      | La console, les projets, le relais vers les API d'administration        |
| `postgres` | La base de l'outil                                                      |
| `valkey`   | Le réveil des workflows de l'outil                                      |
| `executor` | Le dépôt git de chaque projet, son installation et ses vérifications    |

L'exécuteur est sur un réseau qu'il partage avec l'API seule : le code des projets, qu'il fait
tourner, n'atteint ni la base ni les secrets de l'outil. La base de Dev (un Postgres et un Valkey
à part, pour l'environnement Dev de chaque projet) viendra avec le lancement de Dev.

## Avant tout : pas encore de comptes

L'outil n'a pas de comptes : quiconque atteint son adresse voit les projets, lit leur code et
commite dans leurs dépôts. Ne l'ouvrez pas à tout internet. Le plus simple : y accéder par un VPN
(Tailscale, WireGuard), les ports 80 et 443 fermés vers l'extérieur.

## 1. Docker

Depuis le dépôt officiel de Docker :

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Docker ne fait pas tourner les journaux des conteneurs par défaut : `{"log-driver": "local"}` dans
`/etc/docker/daemon.json`, puis `sudo systemctl restart docker`.

## 2. Le code

```bash
sudo git clone https://github.com/NachtTheFerret/nocode-platform.git /opt/nocode
cd /opt/nocode
```

## 3. Les secrets

```bash
cp .env.prod.example .env.prod
```

Dans `.env.prod` :

- `SITE_ADDRESS` : le domaine, qui pointe vers le serveur ; Caddy obtient son certificat.
- `POSTGRES_PASSWORD`, `APP_RW_PASSWORD`, `APP_RO_PASSWORD` : `openssl rand -hex 24` chacun.
- `ENVIRONMENT_KEYS_SECRET`, `EXECUTOR_SECRET` : `openssl rand -hex 32` chacun. Gardez une copie de
  `ENVIRONMENT_KEYS_SECRET` hors du serveur : sans lui, aucune clé d'environnement ne s'ouvre plus.

## 4. Lancer

```bash
BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker compose -f docker-compose.prod.yml ps
```

Chaque service doit être `healthy` ; la console répond alors sur le domaine.

## Mettre à jour

`git pull`, puis la commande de l'étape 4. L'API applique ses migrations au démarrage : copiez la
base d'abord (README, « Migrations »).

## Sauvegarder

- Le volume `postgres-data` : les projets, leurs environnements, leurs brouillons.
- Le volume `workspaces` : les dépôts des projets, le seul exemplaire du code de ceux qui n'ont pas
  de dépôt distant.
- `.env.prod`, à part.
