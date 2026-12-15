import {
  type ArgumentsHost,
  type BeforeApplicationShutdown,
  Catch,
  type DynamicModule,
  Global,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Module,
  StandardSchemaValidationPipe,
  type Type,
} from "@nestjs/common";
import { APP_FILTER, BaseExceptionFilter, DiscoveryModule, DiscoveryService } from "@nestjs/core";
import type { Db } from "@repo/db";
import {
  createEngine,
  defineWorkflow,
  type Engine,
  type EventDefinition,
  stepAwareDb,
  TestTools,
  WorkflowError,
  type WorkflowDefinition,
} from "@repo/workflow";
import type { Redis } from "ioredis";

import { DB } from "#src/database";
import { type ApiEnv, ENV, testModeOpen } from "#src/env";
import { IDENTITY } from "#src/identity";
import { VALKEY } from "#src/valkey";
import {
  type DescribedWorkflow,
  EventsMetadata,
  WorkflowMetadata,
  type WorkflowRun,
} from "#src/workflows/workflow.decorator";

export const ENGINE = Symbol("ENGINE");
export const WORKFLOW_CATALOG = Symbol("WORKFLOW_CATALOG");
/** The root module of the app, as the generator and the console write it: its workflows are filed in none. */
const ROOT_MODULE = "AppModule";
/**
 * The database as the steps of a workflow see it: in a transactional step, the transaction of the
 * step, with its emissions; anywhere else, the database itself.
 */
export const WORKFLOW_DB = Symbol("WORKFLOW_DB");

/** The workflows and the events of the modules the app imports. */
export interface WorkflowCatalog {
  /** By class: what `Workflows.run` looks up. */
  definitions: Map<Function, WorkflowDefinition>;
  /** What each definition does seen from outside: what the admin API says of the app. */
  descriptions: Map<WorkflowDefinition, DescribedWorkflow>;
  events: EventDefinition[];
}

function catalogOf(discovery: DiscoveryService): WorkflowCatalog {
  const definitions = new Map<Function, WorkflowDefinition>();
  const descriptions = new Map<WorkflowDefinition, DescribedWorkflow>();
  for (const wrapper of discovery.getProviders({ metadataKey: WorkflowMetadata.KEY })) {
    const options = discovery.getMetadataByDecorator(WorkflowMetadata, wrapper);
    if (options && wrapper.metatype) {
      // The engine gets the workflow alone: its trigger and its code. What it does seen from
      // outside, its documentation included, is for the admin API.
      const { route, emits, waits, description, ...workflow } = options;
      // The module that declares it, by its class: none in the root module of the app.
      const host = wrapper.host?.metatype?.name;
      const filedIn = host === undefined || host === ROOT_MODULE ? undefined : host;
      const definition = defineWorkflow({
        ...workflow,
        // The instance Nest made, with what it injected: there when a run starts.
        // The code of the class: its steps are methods, the engine is imported.
        run: (_ctx, input) => (wrapper.instance as WorkflowRun).run(input),
      });
      definitions.set(wrapper.metatype, definition);
      descriptions.set(definition, { route, emits, waits, description, module: filedIn });
    }
  }
  const events = new Map<string, EventDefinition>();
  for (const wrapper of discovery.getProviders({ metadataKey: EventsMetadata.KEY })) {
    for (const event of discovery.getMetadataByDecorator(EventsMetadata, wrapper) ?? []) {
      events.set(event.name, event);
    }
  }
  return { definitions, descriptions, events: [...events.values()] };
}

/** What the routes check their own part of a request with: the same refusal, in the same words. */
const WHOLE_INPUT = new StandardSchemaValidationPipe({ transform: false });

/** Runs a workflow of the app in the request: what it returns, or the refusal it throws. */
@Injectable()
export class Workflows {
  constructor(
    @Inject(ENGINE) private readonly engine: Engine,
    @Inject(WORKFLOW_CATALOG) private readonly catalog: WorkflowCatalog,
  ) {}

  async run<Output>(workflow: Type<WorkflowRun<never, Output>>, input: unknown): Promise<Output> {
    const definition = this.catalog.definitions.get(workflow);
    if (!definition) {
      throw new Error(`${workflow.name} is not a provider of a module of this app`);
    }
    // A route whose path gives a part of the input checks it in two pieces, and a rule on the
    // whole (« Contrainte sur l'ensemble ») in none: broken, it is a 400 here, not a 500 of the
    // engine, which parses the input itself.
    await WHOLE_INPUT.transform(input, { type: "body", schema: definition.input });
    return this.engine.runSync(definition as WorkflowDefinition<Output>, input);
  }
}

/** A workflow that refuses answers with its status, like an HttpException. */
@Catch(WorkflowError)
class WorkflowErrorFilter extends BaseExceptionFilter {
  override catch(error: WorkflowError, host: ArgumentsHost) {
    super.catch(new HttpException(error.message, error.status), host);
  }
}

/** Holds the events a module declares: the engine finds them by their metadata. */
@Module({})
class WorkflowEventsModule {}

/** The roles of the engine are started by main.ts, once the migrations have run. */
@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [
    { provide: WORKFLOW_CATALOG, inject: [DiscoveryService], useFactory: catalogOf },
    {
      provide: ENGINE,
      inject: [DB, VALKEY, WORKFLOW_CATALOG, ENV],
      useFactory: (db: Db, connection: Redis, catalog: WorkflowCatalog, env: ApiEnv) => {
        const workflows = [...catalog.definitions.values()];
        const durable = new Set(
          workflows
            .filter((workflow) => workflow.trigger.type !== "http")
            .map((workflow) => workflow.slug),
        );
        return createEngine({
          db,
          connection,
          // Its runs wake through a queue of its own: the other apps run theirs.
          app: IDENTITY.id,
          // A workflow run in a request is not the engine's: it only runs the durable ones. Except
          // the request version of a workflow that was durable: synced, it becomes the current
          // version, so the old one, kept for its runs under way, gets no new run from its trigger.
          workflows: workflows.filter(
            (workflow) => workflow.trigger.type !== "http" || durable.has(workflow.slug),
          ),
          events: catalog.events,
          logger: new Logger("Workflows"),
          // The breakpoints of the test mode: in development, or where ADMIN_TEST_MODE opens it.
          ...(testModeOpen(env) && { testTools: new TestTools() }),
        });
      },
    },
    Workflows,
    { provide: WORKFLOW_DB, inject: [DB], useFactory: (db: Db) => stepAwareDb(db) },
    { provide: APP_FILTER, useClass: WorkflowErrorFilter },
  ],
  exports: [ENGINE, WORKFLOW_CATALOG, WORKFLOW_DB, Workflows],
})
export class WorkflowsModule implements BeforeApplicationShutdown {
  constructor(@Inject(ENGINE) private readonly engine: Engine) {}

  /**
   * The events a module declares to the engine, those that start its workflows included:
   * `imports: [WorkflowsModule.forFeature({ events })]`.
   */
  static forFeature({ events }: { events: readonly EventDefinition[] }): DynamicModule {
    @EventsMetadata(events)
    class ModuleEvents {}
    return { module: WorkflowEventsModule, providers: [ModuleEvents] };
  }

  /** Before the connections close, in onApplicationShutdown: the runs under way end first. */
  async beforeApplicationShutdown() {
    await this.engine.stop();
  }
}
