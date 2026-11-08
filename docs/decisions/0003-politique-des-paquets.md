# 0003 — Politique de sécurité des paquets (pnpm 12)

- Date : 3 novembre 2026
- Statut : acceptée

## Contexte

pnpm 12 applique par défaut un âge minimum de publication (une version de moins de 24 h est
refusée), bloque les scripts d'installation des dépendances et demande une approbation pour les
« agent skills » que certains paquets fournissent. Il peut aussi ajouter de lui-même des
exceptions dans `pnpm-workspace.yaml` quand une version demandée est trop récente.

## Décision

- On respecte l'âge minimum : on prend la version la plus récente qui a plus de 24 h, sans
  `minimumReleaseAgeExclude` permanent. Renovate applique le même délai.
- Tous les scripts d'installation sont refusés (lefthook, msgpackr-extract, esbuild, necord,
  @scarf/scarf). Les hooks Git s'installent via le script `prepare` de la racine.
- Les agent skills des dépendances sont refusés (drizzle-kit, TanStack Router) : pas
  d'instructions tierces dans le contexte des agents. Les particularités utiles vont dans
  `AGENTS.md`.
- Toutes ces décisions sont dans le bloc `permissions` de `pnpm-workspace.yaml`.

## Conséquences

- Relire le diff de `pnpm-workspace.yaml` après chaque `pnpm install`.
- Une nouvelle dépendance avec un script ou des skills fait échouer l'installation jusqu'à une
  décision explicite (`pnpm approve-builds`, `pnpm permissions approve`).
