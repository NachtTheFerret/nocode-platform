import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Documents, Issue } from "@repo/definition";

export interface ReadDefinition {
  documents: Documents;
  issues: Issue[];
}

/** Reads the documents of a definition folder. What cannot be read is reported, not thrown. */
export function readDefinition(directory: string): ReadDefinition {
  const issues: Issue[] = [];

  function parse(path: string, document: string): unknown {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      issues.push({
        document,
        path: "",
        code: "unreadable",
        message: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  function readFolder(folder: string): unknown[] {
    const path = join(directory, folder);
    if (!existsSync(path)) {
      return [];
    }
    return readdirSync(path)
      .filter((file) => file.endsWith(".json"))
      .toSorted()
      .flatMap((file) => {
        const name = file.slice(0, -".json".length);
        const document = `${folder}/${name}`;
        const content = parse(join(path, file), document);
        if (content === undefined) {
          return [];
        }
        if (content === null) {
          const message = "The file holds null, not a document";
          issues.push({ document, path: "", code: "unreadable", message });
          return [];
        }
        const { id } = content as { id?: unknown };
        if (id !== name) {
          issues.push({
            document,
            path: "id",
            code: "wrong_file_name",
            message: `The file is named ${name} and its id is ${String(id)}`,
          });
        }
        return [content];
      });
  }

  const project = parse(join(directory, "project.json"), "project");
  return {
    documents: {
      project,
      apps: readFolder("apps"),
      tables: readFolder("data"),
      events: readFolder("events"),
      workflows: readFolder("workflows"),
      blocks: readFolder("blocks"),
    },
    issues,
  };
}
