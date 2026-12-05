import { Controller, Get, Inject, type INestApplication } from "@nestjs/common";
import { createConnection } from "@repo/queue";
import { defineWorkflow, type Engine, step, WorkflowError } from "@repo/workflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { apiClient, nowhere, startApp } from "#src/testing";
import { VALKEY } from "#src/valkey";
import { ENGINE } from "#src/workflows/workflows.module";

const echo = defineWorkflow({
  slug: "echo",
  trigger: { type: "http" },
  input: z.object({ word: z.string() }),
  // Plain code: the engine gives its context first, the step is imported.
  run: (_ctx, input) => step("say", async () => input.word),
});

const refusal = defineWorkflow({
  slug: "refusal",
  trigger: { type: "http" },
  input: z.unknown(),
  run: async (): Promise<never> => {
    throw new WorkflowError(409, "Not enough stock");
  },
});

@Controller("probe")
class ProbeController {
  constructor(@Inject(ENGINE) private readonly engine: Engine) {}

  @Get("echo")
  probeEcho() {
    return this.engine.runSync(echo, { word: "hello" });
  }

  @Get("refusal")
  probeRefusal() {
    return this.engine.runSync(refusal, {});
  }
}

describe("the workflow engine of the API", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ controllers: [ProbeController] });
  });

  afterAll(async () => {
    await app.close();
  });

  it("runs a workflow in a request", async () => {
    const client = await apiClient(app);

    const { text } = await client.get("/probe/echo").expect(200);

    expect(text).toBe("hello");
  });

  it("answers a refusal of a workflow with its status and its message", async () => {
    const client = await apiClient(app);

    const { body } = await client.get("/probe/refusal").expect(409);

    expect(body).toMatchObject({ statusCode: 409, message: "Not enough stock" });
  });
});

describe("the workflow engine of the API, with Valkey down", () => {
  // oxlint-disable-next-line vitest/expect-expect -- its timeout of 2 s is the assertion
  it("does not keep the API from stopping", async () => {
    const app = await startApp({
      override: (builder) =>
        builder.overrideProvider(VALKEY).useValue(createConnection(`redis://${nowhere}`)),
    });

    await app.close();
  }, 2000);
});
