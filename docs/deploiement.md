# Installer l'outil

L'outil tient dans une seule image (ADR 0021) : une commande, un volume. Deux façons de l'avoir :

- **l'image publiée**, la façon par défaut ;
- **le dépôt GitHub**, d'où l'on construit la même image sur le serveur.

## Avant tout : pas encore de comptes

L'outil n'a pas de comptes : quiconque atteint son adresse voit les projets, lit leur code et
commite dans leurs dépôts. Ne l'ouvrez pas à tout internet. Le plus simple : y accéder par un VPN
(Tailscale, WireGuard), les ports 80 et 443 fermés vers l'extérieur.

## 1. Docker

Sur Debian, depuis le dépôt officiel de Docker :

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin
```

Docker ne fait pas tourner les journaux des conteneurs par défaut : `{"log-driver": "local"}` dans
`/etc/docker/daemon.json`, puis `sudo systemctl restart docker`.

Valkey, dans l'image, demande au serveur de ne pas refuser de mémoire à ses sauvegardes :
`vm.overcommit_memory = 1` dans `/etc/sysctl.d/valkey.conf`, puis `sudo sysctl --system`. Sans
cela, il le rappelle à chaque démarrage, et une sauvegarde peut échouer quand la mémoire manque.

## 2. Lancer l'outil

### Avec l'image publiée (par défaut)

```bash
docker run -d --name nocode --restart unless-stopped \
  -p 80:80 -p 443:443 -v nocode-data:/data \
  -e SITE_ADDRESS=outil.example.com \
  ghcr.io/nachttheferret/nocode-platform
```

L'image n'est pas encore publiée : sans CI, elle se pousse à la main (« Publier l'image », plus
bas). D'ici là, construisez-la depuis le dépôt.

### Depuis le dépôt GitHub

```bash
git clone https://github.com/NachtTheFerret/nocode-platform.git
cd nocode-platform
docker build -t nocode .
docker run -d --name nocode --restart unless-stopped \
  -p 80:80 -p 443:443 -v nocode-data:/data \
  -e SITE_ADDRESS=outil.example.com \
  nocode
```

La construction prend quelques minutes. Le reste est le même qu'avec l'image publiée, `nocode` à
la place de `ghcr.io/nachttheferret/nocode-platform`.

### Ce que l'on peut régler

Rien n'est obligatoire. Au premier démarrage, l'image fait ses secrets, sa base et son Valkey.

| Variable                | Effet                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_ADDRESS`          | Le domaine de l'outil, qui pointe vers le serveur : Caddy obtient le certificat HTTPS. Sans lui, l'outil répond en http sur le port 80                                                      |
| `ALLOWED_HOSTS`         | D'autres noms sous lesquels l'outil répond, séparés par des virgules : le nom du serveur dans le VPN, sans `SITE_ADDRESS`. L'outil refuse une page servie sous un autre nom (DNS rebinding) |
| `ENVIRONMENT_ADDRESSES` | `public` : l'outil ne se connecte qu'à des environnements sur internet, jamais au serveur ni à son réseau (README de l'API). `any` par défaut                                               |
| `LOG_LEVEL`             | Le niveau des journaux de l'API et de l'exécuteur : `info` par défaut                                                                                                                       |

Derrière une plateforme qui tient déjà les ports 80 et 443 (Coolify, Dokploy…) : pas de
`SITE_ADDRESS`, le port 80 du conteneur publié vers la plateforme, et son domaine dans
`ALLOWED_HOSTS`. La plateforme se charge du HTTPS.

## 3. Vérifier

```bash
docker ps
docker logs nocode
```

Le conteneur est `healthy` quand l'API répond, après ses migrations : la console répond alors sur
le domaine.

## Ce que l'image fait tourner

| Processus   | Utilisateur | Rôle                                                                                           |
| ----------- | ----------- | ---------------------------------------------------------------------------------------------- |
| Caddy       | `caddy`     | Le site, `/api` relayé vers l'API ; les ports 80 et 443                                        |
| L'API       | `nocode`    | La console, les projets ; la seule à lire les secrets de l'outil                               |
| L'exécuteur | root        | Le dépôt de chaque projet, son installation et ses vérifications, sous l'utilisateur du projet |
| Postgres    | `postgres`  | La base de l'outil                                                                             |
| Valkey      | `valkey`    | Le réveil des workflows de l'outil                                                             |

Un superviseur (`apps/supervisor`) les lance dans l'ordre, relance celui qui s'arrête, et les
arrête tous proprement avec le conteneur. Postgres, Valkey, l'API et l'exécuteur n'écoutent que
sur `127.0.0.1`, dans le conteneur ; seul Caddy est publié.

## Mettre à jour

L'API applique ses migrations au démarrage : copiez la base d'abord.

```bash
docker exec -u postgres nocode pg_dump -Fc nocode > avant.dump
```

Puis, avec l'image publiée :

```bash
docker pull ghcr.io/nachttheferret/nocode-platform
docker rm -f nocode
```

Ou depuis le dépôt :

```bash
git pull
docker build -t nocode .
docker rm -f nocode
```

Et la commande `docker run` du début, la même. Le volume `nocode-data` garde tout.

## Sauvegarder

Le volume `nocode-data` (`/data` dans le conteneur) est la seule chose à sauvegarder : la base, les
dépôts des projets (le seul exemplaire du code de ceux qui n'ont pas de dépôt distant), les
certificats et les secrets. Conteneur arrêté, sans ce que les vérifications refont (le code
installé de chaque branche, les paquets et les caches de pnpm) :

```bash
docker stop nocode
docker run --rm -v nocode-data:/data -v "$PWD":/sauvegarde debian:trixie-slim \
  tar czf /sauvegarde/nocode-data.tar.gz \
  --exclude='./workspaces/*/work' --exclude='./workspaces/*/.pnpm-store' \
  --exclude='./workspaces/*/.cache' --exclude='./workspaces/*/.local' -C /data .
docker start nocode
```

Pour restaurer, sur un volume vide, conteneur arrêté :

```bash
docker run --rm -v nocode-data:/data -v "$PWD":/sauvegarde debian:trixie-slim \
  tar xzpf /sauvegarde/nocode-data.tar.gz --numeric-owner -C /data
```

Gardez aussi une copie de `/data/secrets.json` hors du serveur : sans `environmentKeysSecret`,
aucune clé d'environnement ne s'ouvre plus.

```bash
docker exec nocode cat /data/secrets.json
```

## Publier l'image

Sans CI GitHub, l'image se construit et se pousse à la main, depuis le dépôt, avec un jeton GitHub
qui a le droit `write:packages` :

```bash
docker build -t ghcr.io/nachttheferret/nocode-platform .
docker login ghcr.io -u NachtTheFerret
docker push ghcr.io/nachttheferret/nocode-platform
```

Le paquet est privé à sa première publication : rendez-le public dans ses réglages sur GitHub, pour
que `docker pull` marche sans compte.
