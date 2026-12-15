# 0021. Une seule image pour installer l'outil

Date : 15 novembre 2026. Statut : accepté. Remplace, dans l'ADR 0020, la section « L'infrastructure » :
le docker compose de l'outil, l'exécuteur dans un conteneur séparé, et la base de Dev dans un
conteneur à part.

## Contexte

L'ADR 0020 lançait l'outil avec docker compose : Caddy, l'API, Postgres et Valkey de l'outil, et
l'exécuteur, soit cinq conteneurs, et sept avec la base de Dev. Le propriétaire veut une
installation simple, comme celle d'Appsmith : une image, une commande, un volume.

## Décision

### Une image, une commande, un volume

```bash
docker run -d --name nocode -p 80:80 -p 443:443 -v nocode-data:/data \
  -e SITE_ADDRESS=outil.example.com ghcr.io/nachttheferret/nocode-platform
```

- **`SITE_ADDRESS`** est facultatif : sans lui, l'outil répond en http sur le port 80. Avec un
  domaine qui pointe vers le serveur, Caddy obtient le certificat HTTPS.
- **Rien d'autre à remplir.** Au premier démarrage, l'image génère ses secrets dans
  `/data/secrets.json`, lisible par root seul : les mots de passe de Postgres et de Valkey,
  `ENVIRONMENT_KEYS_SECRET` et `EXECUTOR_SECRET`.
- **`/data` garde tout** : la base, Valkey, les dépôts des projets, les certificats et les secrets.
  C'est la seule chose à sauvegarder.

### Ce que l'image fait tourner

| Processus   | Utilisateur | Rôle                                                                                                             |
| ----------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| Caddy       | `caddy`     | Le site, `/api` relayé vers l'API ; les ports 80 et 443                                                          |
| L'API       | `nocode`    | La console, les projets ; la seule à lire les secrets de l'outil                                                 |
| L'exécuteur | root        | Le dépôt, l'installation et les vérifications de chaque projet, et son Dev, sous l'utilisateur système du projet |
| Postgres    | `postgres`  | La base de l'outil, et une base par projet pour Dev                                                              |
| Valkey      | `valkey`    | Le réveil des workflows de l'outil, et ceux de Dev                                                               |

- **Un superviseur écrit pour l'outil**, un petit programme Node, lance ces processus dans l'ordre
  (Postgres et Valkey d'abord), les relance s'ils s'arrêtent, et arrête tout proprement. Pas de
  dépendance nouvelle : ni s6-overlay ni supervisord. `tini` est le processus 1 et récupère les
  processus orphelins.
- **Les versions ne changent pas.** L'image part de `postgres:18.6`. Valkey 9.1.3, Node 26.13.0
  et Caddy 2.11.7 sont copiés de leurs images officielles, aux versions de la pile d'aujourd'hui.

### La base de Dev

- **Une base et un rôle Postgres par projet**, dans le même serveur que la base de l'outil. Le rôle
  d'un projet n'a ni le droit de se connecter à la base de l'outil, ni celui de créer des rôles.
- **Un utilisateur Valkey par projet**, limité par ses droits (ACL) aux clés de son préfixe.

### L'isolement

- **La frontière de conteneur entre le code des projets et l'outil disparaît.** Elle est remplacée
  par les utilisateurs système (un par projet), des dossiers fermés aux autres, et les mots de
  passe de Postgres et de Valkey, que le code des projets ne peut pas lire.
- **C'est une limite assumée** pour une installation personnelle. L'exécuteur garde sa liste fermée
  d'actions : il pourra retourner dans un conteneur à lui, ou donner à chaque projet le sien, quand
  l'outil s'ouvrira à d'autres utilisateurs.

### Le développement et la publication

- **`docker-compose.prod.yml` disparaît** : il n'y a qu'une façon d'installer l'outil.
- **`docker/compose.yaml` reste pour développer** : Postgres et Valkey dans des conteneurs, l'API,
  le site et l'exécuteur en processus Node. La base de Dev de chaque projet y vit dans le même
  Postgres, comme dans l'image.
- **Sans CI GitHub**, l'image se construit à la racine du dépôt (`docker build -t nocode .`), sur
  le serveur ou ailleurs, puis se pousse à la main sur le registre de GitHub.

## Conséquences

- L'ADR 0020 renvoie ici pour l'infrastructure ; la conception suit.
- `docs/user/installation.md` décrit la commande unique.
- L'ordre du lot 1 devient : l'image unique, puis Dev dans l'exécuteur (PR 5b), puis le serveur
  de langage (PR 5c).
- Les tests de l'image couvrent le premier démarrage, la génération des secrets, le redémarrage
  d'un processus arrêté, et l'isolement : depuis le code d'un projet, ni `/data/secrets.json`, ni
  la base de l'outil, ni les clés Valkey d'un autre projet.
