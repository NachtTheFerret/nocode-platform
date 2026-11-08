# 0015 — Sauvegardes

- Date : 6 novembre 2026
- Statut : acceptée

## Contexte

En production, la base et les fichiers téléversés ne vivent que dans les volumes Docker d'un
seul serveur. Un disque perdu, une suppression ou une migration ratée les emporte. On veut des
sauvegardes automatiques, chiffrées, hors du serveur, et une restauration qu'on sait faire
marcher.

## Décision

- **Une fonctionnalité `backups`**, sans dépendance, pour la production seulement : les données
  de dev se recréent.
- **restic 0.19** (BSD-2), dans un service `backup` de `docker-compose.prod.yml`. Son image part
  de `postgres:18.6`, pour un `pg_dump` de la même version que le serveur, et y copie le binaire
  de `restic/restic:0.19.1`. restic chiffre, déduplique (une nuit ne stocke que ce qui a changé)
  et gère la rétention.
- **Chaque nuit**, à `BACKUP_AT` (03:00 par défaut, heure de `TZ`) :
  - la base, en `pg_dump` au format custom, passée directement à restic
    (`--stdin-from-command` : un dump qui échoue fait échouer la sauvegarde) ;
  - avec `files`, le volume de RustFS, monté en lecture seule : un fichier ne change jamais
    une fois écrit, la copie reste cohérente sans arrêter RustFS ;
  - puis `restic forget --prune` (7 jours, 4 semaines, 12 mois, réglables ; pas avec
    `BACKUP_PRUNE=false`, pour un dépôt en ajout seul) et `restic check`.
- **Destination** : `RESTIC_REPOSITORY`, tout ce que restic gère : S3 (Backblaze B2, Scaleway,
  OVH, AWS…), SFTP (Hetzner Storage Box), rest-server. Elle doit être hors du serveur.
  `RESTIC_PASSWORD` chiffre le dépôt : sans lui, les sauvegardes sont illisibles. Le serveur
  peut effacer un dépôt où il écrit : mieux vaut un dépôt où il ajoute sans supprimer
  (rest-server `--append-only`, clé S3 sans suppression et verrouillage des objets), avec le
  `forget --prune` lancé d'ailleurs. Les sauvegardes gardent un compte supprimé jusqu'à
  l'expiration de la dernière qui le contient (douze mois avec les réglages par défaut) : c'est
  le délai d'un effacement. Après une restauration, les suppressions faites depuis la
  sauvegarde sont à refaire.
- **Surveillance** : le conteneur devient `unhealthy` si la dernière sauvegarde a échoué ou date
  de plus de 26 heures. `BACKUP_PING_URL`, optionnelle, est appelée à chaque sauvegarde (avec
  `/fail` en cas d'échec), au format de Healthchecks.io : on est prévenu quand une nuit manque.
- **Restauration** par un service `restore`, dans un profil Compose pour ne jamais démarrer
  seul. On arrête la pile, on lance `restore`, avec en option l'identifiant de la sauvegarde
  de la base (puis, avec `files`, celui des fichiers ; la dernière par défaut), puis on
  redémarre. La base est restaurée à côté de l'actuelle, qui ne la remplace qu'une fois la
  restauration réussie ; une restauration arrêtée entre les deux se termine à la relance. Avec
  `files`, le volume de RustFS reprend les fichiers de la sauvegarde. La CI la rejoue : sauvegarde, données effacées,
  restauration, données revenues.

## Options écartées

- **pgBackRest ou WAL-G** : restauration à la seconde près par l'archivage continu des WAL,
  mais une configuration et une surveillance de plus. À envisager quand perdre une journée de
  données n'est pas acceptable.
- **Copier les volumes de Postgres** : des fichiers copiés pendant que le serveur écrit ne
  forment pas une base cohérente.
- **Une image toute faite** (postgres-backup-s3 et ses cousines) : la base seule, un seul type
  de destination, souvent sans chiffrement.
- **rclone pour les fichiers** : un second outil, sans la déduplication ni le chiffrement de
  restic par défaut.
- **Sauvegarder Valkey** : il ne garde que des jobs en cours, que les apps recréent.

## Conséquences

- Jusqu'à 24 heures de données perdues au pire.
- Un dump complet chaque nuit : convient jusqu'à quelques dizaines de Go de base.
- `RESTIC_PASSWORD` se garde hors du serveur (gestionnaire de mots de passe) : le serveur perdu,
  c'est lui qui rend les sauvegardes lisibles.
- Avec un fournisseur S3 à la place de RustFS, les fichiers ne sont pas sauvegardés : on active
  le versioning chez le fournisseur.
- Les jobs en attente dans Valkey au moment d'une restauration sont perdus.
