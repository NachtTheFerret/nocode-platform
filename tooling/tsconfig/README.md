# @repo/tsconfig

Presets TypeScript : `base` (options communes, `rootDir` via `${configDir}`), `library`
(packages, ES2025 sans DOM), `nest` (décorateurs, types `node`) et `react-vite` (DOM, JSX,
types Vite). Chaque package précise son environnement d'exécution : `types: ["node"]`, ou la
lib `dom` s'il tourne aussi dans le navigateur.
