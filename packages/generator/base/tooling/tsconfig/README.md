# @repo/tsconfig

TypeScript presets: `base` (common options, `rootDir` through `${configDir}`), `library` (packages,
ES2025 without the DOM), `nest` (decorators, `node` types). Each package says where it runs:
`types: ["node"]`, or the lib `dom` if it also runs in the browser.
