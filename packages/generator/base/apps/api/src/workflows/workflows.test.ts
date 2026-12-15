import { setTimeout as delay } from "node:timers/promises";

import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  type INestApplication,
  Module,
  Param,
  Post,
} from "@nestjs/common";
import type { Db } from "@repo/db";
import { defineEvent, defineWorkflow, type Engine, Step, WorkflowError } from "@repo/workflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { DB } from "#src/database";
import { apiClient, startApp } from "#src/testing";
import { operationOf, Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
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

  async run(input: { name: string }) {
    return this.greet(input.name);
  }

  @Step()
  async greet(name: string) {
    return this.greeter.greet(name);
  }
}

/** Its step written as a method, with what the class injects. */
@Workflow({
  slug: "probe-quote",
  trigger: { type: "http" },
  input: z.object({ quantity: z.number() }),
})
class QuoteWorkflow implements WorkflowRun<{ quantity: number }, string> {
  constructor(@Inject(Greeter) private readonly greeter: Greeter) {}

  async run(input: { quantity: number }) {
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

/** A rule on the whole input, and a parameter of the path among its fields. */
const bookInput = z
  .object({ id: z.string(), from: z.iso.date(), to: z.iso.date() })
  .refine((v) => v.to >= v.from, "La fin vient avant le début.");

@Workflow({ slug: "probe-book", trigger: { type: "http" }, input: bookInput })
class BookWorkflow implements WorkflowRun<z.output<typeof bookInput>, string> {
  async run(input: z.output<typeof bookInput>) {
    return `${input.id}: ${input.from} - ${input.to}`;
  }
}

/** The requests of `RentWorkflow` under way, for each van and at most at once. */
const renting = { now: new Map<string, number>(), most: 0 };

/** One request at a time for each van, as the setting of the workflow says (K19). */
@Workflow({
  slug: "probe-rent",
  trigger: { type: "http" },
  input: z.object({ van: z.string() }),
  oneAtATime: "van",
})
class RentWorkflow implements WorkflowRun<{ van: string }, void> {
  async run(input: { van: string }) {
    await this.rent(input.van);
  }

  @Step()
  async rent(van: string) {
    const together = (renting.now.get(van) ?? 0) + 1;
    renting.now.set(van, together);
    renting.most = Math.max(renting.most, together);
    await delay(20);
    renting.now.set(van, together - 1);
  }
}

/** As the editor writes the route of a workflow whose path has a parameter. */
@Controller("probe")
class BookController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("sites/:id/bookings")
  async book(
    @Param({ schema: z.object(bookInput.shape).pick({ id: true }) })
    params: Pick<z.output<typeof bookInput>, "id">,
    @Body({ schema: z.object(bookInput.shape).omit({ id: true }) })
    body: Omit<z.output<typeof bookInput>, "id">,
  ) {
    return this.workflows.run(BookWorkflow, { ...body, ...params });
  }
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [pinged] })],
  controllers: [BookController],
  providers: [
    Greeter,
    BookWorkflow,
    GreetWorkflow,
    QuoteWorkflow,
    RentWorkflow,
    OnPingWorkflow,
    MovedWorkflowV1,
    MovedWorkflow,
  ],
})
class ProbeModule {}

/** Documented in its decorator, as the editor writes it. */
@Workflow({
  slug: "probe-documented",
  name: "Sonder",
  description: "# Sonder\n\nRépond **tout de suite**.",
  trigger: { type: "http" },
  input: z.object({}),
})
class DocumentedWorkflow implements WorkflowRun {
  async run() {}
}

describe("the operation of the route of a workflow", () => {
  it("is the name and the documentation its decorator says, read there", () => {
    expect(operationOf(DocumentedWorkflow)).toEqual({
      summary: "Sonder",
      description: "# Sonder\n\nRépond **tout de suite**.",
    });
  });

  it("says nothing its decorator does not", () => {
    expect(operationOf(GreetWorkflow)).toEqual({});
  });
});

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

  it("runs one request at a time by the field its decorator names (K19)", async () => {
    const workflows = app.get(Workflows);

    await Promise.all(Array.from({ length: 5 }, () => workflows.run(RentWorkflow, { van: "a" })));

    expect(renting.most).toBe(1);
  });

  it("checks a rule on the whole input of a route with a parameter: 400, in the words of the rule (K10)", async () => {
    const client = await apiClient(app);
    const send = (body: object) => client.post("/probe/sites/s-1/bookings").send(body);

    const { text } = await send({ from: "2026-12-15", to: "2026-12-16" }).expect(201);
    expect(text).toBe("s-1: 2026-12-15 - 2026-12-16");

    const { body: refused } = await send({ from: "2026-12-16", to: "2026-12-15" }).expect(400);
    expect(refused).toMatchObject({ message: ["La fin vient avant le début."] });

    // A field of its own is refused by the route, before the rule.
    const { body: missing } = await send({ from: "2026-12-16" }).expect(400);
    expect(missing.message).toEqual([expect.stringMatching(/^to: /)]);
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

const bareRefusal = defineWorkflow({
  slug: "bare-refusal",
  trigger: { type: "http" },
  input: z.unknown(),
  run: async (): Promise<never> => {
    throw new WorkflowError(404);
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

  @Get("bare-refusal")
  probeBareRefusal() {
    return this.engine.runSync(bareRefusal, {});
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

  it("answers a refusal without a message with one in French (test of 2026-12-13, J20)", async () => {
    const client = await apiClient(app);

    const { body } = await client.get("/probe/bare-refusal").expect(404);

    expect(body).toMatchObject({
      statusCode: 404,
      message: "The workflow refused the request (status 404).",
    });
  });
});
