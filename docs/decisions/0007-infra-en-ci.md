# 0007 — Postgres et Valkey en CI via le compose de dev

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

La CI a besoin de Postgres et Valkey pour les tests et l'e2e. Les `services:` de GitHub Actions
démarrent avant le checkout : ils ne peuvent ni construire notre image Postgres ni exécuter le
script qui crée les rôles `app_rw` et `app_ro`.

## Décision

La CI démarre l'infra avec `pnpm infra:up`, comme en local. Les mots de passe viennent de
`docker/.env`, copié de son exemple. Le script des rôles est intégré à l'image Postgres
(`docker/postgres/Dockerfile`) plutôt que monté depuis le disque, pour fonctionner avec
n'importe quel daemon Docker, y compris distant.

## Conséquences

- Mêmes rôles et même initialisation en local, en CI et en production.
- Les URL de base de données viennent des `.env` copiés des exemples, comme en local : chaque
  paquet garde son rôle (le bot, `app_ro`). Une seule URL dans l'environnement du job faisait
  tourner les tests du bot avec `app_rw`.
- `pnpm infra:up` reconstruit l'image (`--build`) ; le cache rend l'opération quasi instantanée.
- Le job principal lance toutes les tâches, pas `--affected` du document de départ : il va par
  paquet, et sauterait les vérifications de la racine (les marqueurs de chaque fichier) comme
  les tâches qui lisent un fichier d'un autre dossier. Toutes les tâches y prennent environ une
  minute.
- Deux jobs à part vérifient ce que le job principal ne voit pas. `bootstrap` rejoue le
  démarrage rapide sur un clone neuf, avec les secrets que génère le script et aucun du job.
  `images` construit et démarre la pile de `docker-compose.prod.yml`, puis l'interroge à
  travers Caddy.
- Le template a trois jobs de plus, qui disparaissent des projets
  ([ADR 0012](0012-fonctionnalites-optionnelles.md)) :
  - `features` bootstrape le commit sans fonctionnalité, avec chacune seule et avec toutes,
    lance la vérification complète et démarre sa pile de production ;
  - `features-later` vérifie qu'ajouter ou retirer une fonctionnalité donne les fichiers d'un
    bootstrap direct ;
  - `fresh-copy` rejoue « Use this template » puis le bootstrap sans option.
