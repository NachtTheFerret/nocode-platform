# @repo/schemas

Schémas zod partagés entre le navigateur et Node : validation des requêtes de l'API, des
formulaires du front qui les envoient (`apps/web` en dépend dès le premier) et, avec `queue`,
des jobs. Le `.meta({ id })` d'un schéma donne son nom
au composant OpenAPI. Pas de types `node` : ce package doit rester utilisable dans le navigateur.

Un fichier par sujet, réexporté par `src/index.ts`.

<!-- feature:files -->

`file.ts` : fichier téléversé (`UploadedFile` : type détecté, taille, dimensions des images). Le
nom évite de masquer le type `File` du navigateur.

<!-- end feature:files -->
