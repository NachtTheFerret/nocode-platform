# @repo/files

Ce que le service de fichiers accepte et comment ses fichiers s'adressent, partagé par l'API,
`@repo/storage` et le front. Utilisable dans le navigateur comme dans Node.

- Types acceptés : `IMAGE_TYPES` (10 Mo, 50 mégapixels), `DOCUMENT_TYPES` et `TEXT_TYPES`
  (50 Mo). `ACCEPTED_FILES` pour l'attribut `accept` d'un champ fichier.
- `uploadProblem(file)` : vérification dans le navigateur avant l'envoi (extension, taille).
  L'API décide, d'après le contenu.
- `formatBytes(bytes)`.

<!-- feature:images -->

`imageUrl(baseUrl, fileId, width)` et `imageSrcSet(baseUrl, fileId, originalWidth)` : URL
d'imgproxy, qui choisit AVIF ou WebP selon le navigateur.
`IMAGE_WIDTHS` : les largeurs des presets `w<largeur>` d'imgproxy, définis par
`IMGPROXY_PRESETS` de `docker/imgproxy.env`. Un test de `@repo/storage` vérifie
qu'ils correspondent.

<!-- end feature:images -->

Voir [ADR 0011](../../docs/decisions/0011-fichiers-et-images.md).
