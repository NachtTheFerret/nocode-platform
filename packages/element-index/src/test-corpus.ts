import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { readDefinition } from "@repo/generator";

// What the tests read: the demo written by hand, and the definitions of the generator's examples.
// For the tests only: the index of the package does not export it.

// The documents are loose JSON here, as in the generator's tests.
type Json = any;

const DEMO = join(import.meta.dirname, "../fixtures/demo");
const FIXTURES = join(import.meta.dirname, "../../generator/fixtures");
const BOUTIQUE = join(import.meta.dirname, "../../definition/src/fixtures/boutique");

const walk = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

/**
 * The files of the demo (fixtures/demo, a shop written by hand that compiles against the
 * generated base), by their path in it.
 */
export function demoFiles(): { path: string; text: string }[] {
  return walk(DEMO).map((path) => ({
    path: relative(DEMO, path).replaceAll("\\", "/"),
    text: readFileSync(path, "utf8"),
  }));
}

/** The boutique, the operations and the app shipping, as check-project puts them together. */
export function generatorDocuments(): Json {
  const boutique = readDefinition(BOUTIQUE).documents as Json;
  const operations = readDefinition(join(FIXTURES, "operations")).documents as Json;
  const both = (kind: string) => [...boutique[kind], ...operations[kind]];
  return {
    project: boutique.project,
    apps: [...both("apps"), JSON.parse(readFileSync(join(FIXTURES, "shipping.json"), "utf8"))],
    tables: both("tables"),
    events: both("events"),
    workflows: both("workflows"),
    blocks: both("blocks"),
  };
}
