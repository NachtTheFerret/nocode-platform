import { Controller, Get, Inject, Injectable, type INestApplication, Module } from "@nestjs/common";
import type { Db } from "@repo/db";
import {
  defineEvent,
  defineWorkflow,
  type Engine,
  Step,
  type WorkflowContext,
  WorkflowError,
} from "@repo/workflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { DB } from "#src/database";
import { apiClient, startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import {
  ENGINE,
  WORKFLOW_CATALOG,
  type WorkflowCatalog,
  Workflows,
  WorkflowsModule,
} from "#src/workflows/workflows.module";

@Injectable()
class Greeter {
  greet(name: string) {
    return `hello ${name}`;
  }
}

const pinged = defineEvent("probe.pinged", z.object({ word: z.string() }));

@Workflow({ slug: "probe-greet", trigger: { type: "http" }, input: z.object({ name: z.string() }) })
class GreetWorkflow implements WorkflowRun<{ name: string }, string> {
  constructor(@Inject(Greeter) private readonly greeter: Greeter) {}

  run(ctx: WorkflowContext, input: { name: string }) {
    return ctx.step("greet", async () => this.greeter.greet(input.name));
  }
}

/** Its step written as a method, which the engine finds with no ctx. */
@Workflow({
  slug: "probe-quote",
  trigger: { type: "http" },
  input: z.object({ quantity: z.number() }),
})
class QuoteWorkflow implements WorkflowRun<{ quantity: number }, string> {
  constructor(@Inject(Greeter) private readonly greeter: Greeter) {}

  async run(_ctx: WorkflowContext, input: { quantity: number }) {
    return this.price(input.quantity);
  }

  @Step()
  async price(quantity: number) {
    return `${this.greeter.greet("buyer")}: ${quantity * 5}`;
  }
}

@Workflow({
  slug: "probe-on-ping",
  trigger: { type: "event", event: pinged.name },
  input: pinged.schema,
})
class OnPingWorkflow implements WorkflowRun {
  async run() {}
}

@Workflow({
  slug: "probe-moved",
  version: 1,
  trigger: { type: "event", event: pinged.name },
  input: pinged.schema,
})
class MovedWorkflowV1 implements WorkflowRun {
  async run() {}
}

@Workflow({ slug: "probe-moved", version: 2, trigger: { type: "http" }, input: z.object({}) })
class MovedWorkflow implements WorkflowRun {
  async run() {}
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [pinged] })],
  providers: [
    Greeter,
    GreetWorkflow,
    QuoteWorkflow,
    OnPingWorkflow,
    MovedWorkflowV1,
    MovedWorkflow,
  ],
})
class ProbeModule {}

describe("the workflows of the modules of the app", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ imports: [ProbeModule] });
  });

  afterAll(async () => {
    await app.close();
  });

  it("runs a workflow a module provides, with what it injects", async () => {
    await expect(app.get(Workflows).run(GreetWorkflow, { name: "Ada" })).resolves.toBe("hello Ada");
  });

  it("runs a workflow whose step is a method, with what its class injects", async () => {
    await expect(app.get(Workflows).run(QuoteWorkflow, { quantity: 3 })).resolves.toBe(
      "hello buyer: 15",
    );
  });

  it("finds the workflows and the events of the modules", () => {
    const catalog = app.get<WorkflowCatalog>(WORKFLOW_CATALOG);

    expect([...catalog.definitions.keys()]).toEqual(
      expect.arrayContaining([GreetWorkflow, OnPingWorkflow]),
    );
    expect(catalog.events.map((event) => event.name)).toContain("probe.pinged");
  });

  it("gives the engine the durable workflows and the events, not those run in a request", async () => {
    const engine = app.get<Engine>(ENGINE);
    await engine.sync();

    await expect(engine.trigger("probe-greet", { name: "Ada" })).rejects.toThrow(
      "Unknown workflow",
    );
    await expect(engine.emit("probe.pinged", { word: "hi" })).resolves.toBeTypeOf("string");
  });

  it("makes current the request version of a workflow that was durable: the old one takes no new run", async () => {
    await app.get<Engine>(ENGINE).sync();

    const { rows } = await app
      .get<Db>(DB)
      .$client.query("select current_version from wf.workflows where slug = 'probe-moved'");

    expect(rows).toEqual([{ current_version: 2 }]);
  });

  it("refuses a class no module of the app provides", async () => {
    class Stranger implements WorkflowRun {
      async run() {}
    }

    await expect(app.get(Workflows).run(Stranger, {})).rejects.toThrow("not a provider");
  });
});

const echo = defineWorkflow({
  slug: "echo",
  trigger: { type: "http" },
  input: z.object({ word: z.string() }),
  run: (ctx, input) => ctx.step("say", async () => input.word),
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
