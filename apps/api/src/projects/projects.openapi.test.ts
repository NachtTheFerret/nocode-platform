import { NestFactory } from "@nestjs/core";
import { describe, expect, it } from "vitest";

import { AppModule } from "#src/app.module";
import { createOpenApiDocument } from "#src/app.setup";

/** The answers each route of the projects documents, by operation: the client types its errors from them. */
async function answersOf() {
  // As src/openapi.ts writes the document: the module graph, no service started.
  const app = await NestFactory.create(AppModule, { preview: true, logger: false });
  const document = createOpenApiDocument(app);
  await app.close();
  const answers: Record<string, string[]> = {};
  for (const path of Object.values(document.paths)) {
    for (const operation of Object.values(path)) {
      const { operationId, tags, responses } = operation as {
        operationId?: string;
        tags?: string[];
        responses?: Record<string, unknown>;
      };
      if (operationId && tags?.includes("projects")) {
        answers[operationId] = Object.keys(responses ?? {}).toSorted();
      }
    }
  }
  return answers;
}

describe("the document of the routes of the projects", () => {
  it("says every answer a route gives, not only its success", async () => {
    const relayed = ["200", "400", "404", "502"];

    expect(await answersOf()).toEqual({
      listProjects: ["200"],
      createProject: ["201", "400", "409"],
      renameProject: ["200", "400", "404"],
      deleteProject: ["204", "400", "404"],
      addApplication: ["201", "400", "404", "409"],
      renameApplication: ["200", "400", "404", "409"],
      deleteApplication: ["204", "400", "404"],
      addEnvironment: ["201", "400", "404", "409"],
      saveEnvironment: ["200", "400", "404", "409"],
      deleteEnvironment: ["204", "400", "404"],
      testConnection: ["200", "400"],
      readEnvironmentMeta: relayed,
      listEnvironmentWorkflows: relayed,
      readEnvironmentEngine: relayed,
      listEnvironmentRuns: relayed,
      readEnvironmentRun: relayed,
      readEnvironmentStep: relayed,
      readEnvironmentHealth: ["200", "400", "404"],
      readEnvironmentPlan: ["200", "400", "404"],
      readApplicationRoutes: relayed,
      readEnvironmentRunFacets: relayed,
      readFluxLayout: ["200", "400", "404"],
      listSavedViews: ["200", "400", "404"],
      createSavedView: ["201", "400", "404", "409"],
      saveView: ["200", "400", "404", "409"],
      deleteSavedView: ["204", "400", "404"],
      saveFluxLayout: ["200", "400", "404"],
    });
  });
});
