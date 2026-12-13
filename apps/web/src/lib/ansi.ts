// The escapes of a terminal: colours, and moves of its cursor, that a tool writes when it takes
// its output for one (turbo, vitest, pnpm). In a page they read as « [32m✓[39m ».
// oxlint-disable-next-line no-control-regex -- the escape character is what is looked for
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-_])/g;

/** A text a command wrote, without the escapes of a terminal. */
export function withoutAnsi(text: string) {
  return text.replace(ESCAPES, "");
}
