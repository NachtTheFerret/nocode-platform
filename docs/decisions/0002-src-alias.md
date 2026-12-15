# 0002 — The `#src/*` alias in the React apps

- Date: 3 November 2026
- Status: accepted

## Context

Internal aliases go through the subpath imports `#src/*` of `package.json`, without an extension.
TypeScript 7 does not complete the extension of an `imports` target: it needs an exact one. Vite
does complete the extension of a single target, but only tries the first target of an array. In a
Nest app (only `.ts` files), `"#src/*": "./src/*.ts"` is enough. In a React app (`.ts` and `.tsx`),
no single declaration suits both tools.

## Decision

- Nest apps and packages: `"#src/*": "./src/*.ts"`.
- React apps: `"#src/*": ["./src/*.ts", "./src/*.tsx"]` for TypeScript, plus a `resolve.alias` line
  in `vite.config.ts` that reproduces `#src/` for Vite.

## Consequences

- The same convention everywhere: `#src/...`, without an extension. shadcn/ui recognises it and
  generates its imports with it.
- The mapping exists in two places in the React apps (`package.json` and `vite.config.ts`).
- Files that are not TypeScript (CSS) are imported relatively.
