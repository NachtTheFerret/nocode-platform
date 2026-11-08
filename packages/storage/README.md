# @repo/storage

Stockage des fichiers dans un S3 (RustFS en Docker, ou un fournisseur), pour Node.

- `storageEnv()` : `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` (vrai par défaut, requis par RustFS).
- `createStorage(env)`, `ensureBucket`, `pingStorage`, `openFile`, `deleteFile`.
- `storeFile(storage, key, stream, filename)` : détecte le type d'après le contenu
  (`file-type`, ou extension et UTF-8 pour le texte). Une image est lue en entier et décodée
  par sharp, qui donne ses dimensions ; un autre fichier part en flux, interrompu au-delà de
  la limite. Un refus lève `FileRejectedError` (`unsupported-type`, `too-large`,
  `invalid-image`).
- Une app bundlée qui utilise ce package déclare aussi `@aws-sdk/client-s3`,
  `@aws-sdk/lib-storage`, `file-type` et `sharp`.

Les tests utilisent le vrai RustFS : `pnpm infra:up` avant. Voir
[ADR 0011](../../docs/decisions/0011-fichiers-et-images.md).

<!-- feature:images -->

`imgproxy.test.ts` et `presets.test.ts` vérifient imgproxy : seuls ses presets et le bucket
des fichiers passent, et ses presets suivent `IMAGE_WIDTHS` de `@repo/files`.

<!-- end feature:images -->
