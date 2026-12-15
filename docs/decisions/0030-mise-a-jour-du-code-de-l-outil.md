# 0030. La mise à jour du code de l'outil dans un projet

Date : 15 décembre 2026. Statut : accepté le 15 décembre 2026 (« Oui, les six », sur le point K2 du
troisième test de jardinage). Revient en partie sur l'ADR 0019, qui disait « plus de régénération ».

## Contexte

L'outil écrit une partie du code d'un projet : le moteur des workflows, l'API d'administration, le
module des événements, la configuration de pnpm, de Turborepo et de TypeScript. Il l'écrit une fois, au
monorepo de départ et à chaque application ajoutée.

Ce code évolue ensuite dans l'outil, et le projet ne le reçoit pas. Le test l'a montré (K2) : un projet
fait une semaine plus tôt n'avait ni les actions sur les runs, ni l'ajout de lignes en lot, et la console
lui disait de « régénérer le projet », ce que rien dans l'outil ne faisait.

L'ADR 0019 a retiré la régénération pour une bonne raison : le dépôt git est la référence, et une
génération ne doit pas écrire par-dessus ce que les développeurs y ont fait. Cette raison tient
toujours.

## Décision

**Réglages du projet → Dépôt → « Mettre à jour le code de l'outil »** apporte au projet ce que l'outil
écrit aujourd'hui, par une demande de fusion que le développeur relit. Rien ne change sur ses branches
avant qu'il ne la fusionne.

### Trois versions, et une fusion de git

- **La base** est le dernier commit de l'outil dans l'histoire de la branche : celui du monorepo de
  départ, ou d'une mise à jour. Il se reconnaît à son auteur et à son sujet. Rien n'est gardé dans la
  base de données de l'outil : le dépôt suffit, même cloné ailleurs puis relié de nouveau.
- **Ce que l'outil écrit aujourd'hui** est un commit posé sur cette base, avec les applications du
  projet, leurs noms et leurs ports.
- **La tête de la branche** est ce que le projet en a fait.

`git merge-tree` fusionne les trois. Le résultat est un seul commit de fusion, sur une branche à part
(`mise-a-jour-outil`, puis `-2`…), avec sa demande de fusion (ADR 0029) : ses vérifications, ses
migrations et ses avertissements sont ceux de n'importe quelle demande. Le commit de l'outil est le
second parent : la mise à jour suivante part de lui.

### Ce que les deux ont changé

Un fichier changé par le projet et par l'outil au même endroit se règle avant d'ouvrir la demande, dans
la même fenêtre que les conflits d'une demande (K27) : garder sa version, celle de l'outil, ou écrire le
texte.

### Ce qui n'est pas touché

- **Le code du projet** : workflows, événements, tables, modules. L'outil ne compare que ce qu'il
  écrit.
- **Un fichier ou une application supprimés** restent supprimés, sauf si l'outil a changé le fichier
  depuis : c'est alors un conflit, à régler.
- **Un dépôt que l'outil n'a pas écrit** : l'outil le dit, et ne propose rien. Il ne saurait pas ce qui
  vient de lui.

## Conséquences

- **Le fichier de verrouillage** (`pnpm-lock.yaml`) n'est pas refait par l'outil : quand des paquets
  changent, la fenêtre dit de lancer `pnpm install` sur la branche, et de commiter le verrou. Le refaire
  demanderait d'installer avant tout commit, ce que l'exécuteur ne fait qu'aux vérifications.
- **Une migration** des tables du moteur est écrite comme après tout commit qui change une table.
- **Une application ajoutée après la dernière mise à jour** n'a pas de base à elle. Elle est déduite
  d'une application qui y était : deux changements de l'outil aux mêmes lignes peuvent donner un faux
  conflit, qui se règle comme un vrai.
- **Un squash chez l'hébergeur** perd le commit de l'outil : la mise à jour suivante part du précédent,
  et peut redonner des conflits déjà réglés. L'outil ne squashe jamais (ADR 0029).
- **Le nom du monorepo** reste celui qu'il a reçu, même si le projet a été renommé.
- La commande `generate` et sa fusion à trois, par définition en JSON, ne changent pas : elles servent
  aux vérifications du générateur.

## Écarté

- **Écrire sur la branche sans demande :** un changement du moteur se relit et se vérifie.
- **Une mise à jour automatique à chaque version de l'outil :** le développeur choisit quand.
- **Garder la base dans l'outil** (`generation.json`) : elle se perdrait avec un dépôt relié ailleurs,
  et pourrait diverger du code.
- **Publier le moteur comme un paquet npm :** le code du projet vit sans l'outil (ADR 0019), et on le
  lit et le change sur place.
