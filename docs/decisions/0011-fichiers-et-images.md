# 0011 — Fichiers et images

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

Les projets ont besoin de téléverser des images et d'autres fichiers (PDF, documents, archives,
texte), de les stocker hors de la base et de servir les images à la taille et au format dont
chaque écran a besoin.

## Décision

- **Stockage** : un stockage compatible S3, RustFS 1.0 en conteneur (Apache-2.0) en dev
  comme en prod ; n'importe quel fournisseur S3 s'y substitue par `S3_ENDPOINT`. MinIO ne
  publie plus d'images communautaires, Garage (AGPL) demande une configuration de cluster.
  L'API crée le bucket à son démarrage, comme elle applique les migrations.
- **Téléversement par l'API** (`POST /files`, multipart, multer) : un moteur de stockage
  multer passe le flux à `@repo/storage`, sans copie sur disque. Le type vient du contenu
  (signature lue par `file-type`), jamais du client ; le texte (TXT, CSV, Markdown), qui n'a
  pas de signature, est reconnu par son extension et une vérification UTF-8, même s'il commence
  comme la signature d'un autre type (un CSV qui commence par « MZ »). Le SVG et le
  HTML sont refusés, même sous un nom de texte : un texte qui commence par une balise l'est
  aussi, car imgproxy le servirait comme une image SVG. Le nom enregistré prend une extension
  du type détecté : un ZIP nommé `rapport.cmd` devient `rapport.zip`. Le renommer plutôt que
  le refuser laisse passer une photo JPEG enregistrée en `.png`, cas courant.
  - Images (JPEG, PNG, WebP, AVIF, GIF ; 10 Mo, 50 mégapixels) : lues en entier et décodées
    par sharp, qui relève les dimensions après l'orientation EXIF. Une image tronquée ou
    forgée est refusée avant d'être stockée ; une image trop grande l'est d'après son
    en-tête, sans être décodée. Un PNG animé est un PNG.
  - Autres fichiers (50 Mo) : envoyés en flux (upload multipart S3), interrompus au-delà de
    la limite sans rien laisser dans le bucket.
  - Réponses : 415 pour un type refusé, 413 au-delà de la limite, 400 pour une image
    illisible.
- **Base** : une table `files` (nom enregistré, type détecté, taille, dimensions des images) ;
  l'id sert de clé dans le stockage.
- **Images servies par imgproxy 4** (Apache-2.0) depuis le bucket : redimensionnées à la
  demande, en AVIF ou WebP selon l'en-tête `Accept`, mises en cache un an par le navigateur
  (`Vary: Accept`). Seuls des presets de largeur (`w320` à `w1920`) sont acceptés, sur le
  seul bucket des fichiers : les URL n'ont pas besoin d'être signées et le front les
  construit (`imageUrl`, `imageSrcSet` de `@repo/files`). Caddy le sert sous `/img`, le
  proxy de Vite aussi.
- **Autres fichiers servis par l'API** (`GET /files/:id/content`) : relayés en flux depuis le
  stockage, `inline` pour les images et les PDF, `attachment` sinon, avec
  `Cache-Control: immutable` (un fichier ne change jamais) et une CSP `sandbox`. L'id, qui ne
  se devine pas, vaut le lien : qui lit le journal d'accès ou la base, le rôle `app_ro`
  compris, peut télécharger le fichier. Un fichier privé demande une route qui vérifie son
  propriétaire, laissée au projet.
- **Front** : vérification avant l'envoi (extension et taille, `uploadProblem`), puis
  `srcset`/`sizes` et dimensions réservées pour les images.

## Conséquences

- Deux services de plus dans `docker/compose.yaml` et en production ; `pnpm bootstrap`
  génère les clés S3 et complète les `.env` existants.
- Les largeurs de `@repo/files` et les presets d'imgproxy (`docker/imgproxy.env`, lu par les
  deux fichiers compose) doivent rester identiques : un test de `@repo/storage` le vérifie.
- L'API utilise les clés racine de RustFS. Pour un vrai déploiement, créer une clé limitée
  au bucket, ou utiliser celles d'un fournisseur S3.
- Pas de limite de débit sur `POST /files` ; sans `auth`, pas d'authentification non plus,
  comme sur le reste de l'API. Avec `auth`, il demande une session.
- Un fichier téléversé mais jamais rattaché reste stocké. Un nettoyage périodique (job
  BullMQ répétable) sera à ajouter si le volume le justifie.
- RustFS est jeune (1.0 en octobre 2026) : à surveiller, et remplaçable par tout S3.
