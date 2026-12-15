import { applyDecorators, Injectable, type Type } from "@nestjs/common";
import { DiscoveryService } from "@nestjs/core";
import type { EventDefinition, WorkflowTrigger } from "@repo/workflow";
import type { z } from "zod";

/** The route of a workflow its HTTP trigger runs: as the controller of its module serves it. */
export interface WorkflowRoute {
  method: string;
  path: string;
}

/**
 * What a workflow does seen from outside, for the admin API that describes the app: never given
 * to the engine, whose trigger and code stay what they are.
 */
export interface WorkflowDescription {
  /** Its documentation as the definition writes it, in Markdown. */
  description?: string;
  route?: WorkflowRoute;
  /** The events its steps emit, however deep. */
  emits?: readonly string[];
  /** The events its steps wait for, however deep. */
  waits?: readonly string[];
}

/**
 * What the admin API says of a workflow: what its decorator describes, and the NestJS module that
 * declares it (`OrdersModule`), which the engine finds when the app starts; none in the root
 * module of the app, `AppModule`. A decorator names no module: its place in the code says it.
 */
export interface DescribedWorkflow extends WorkflowDescription {
  module?: string;
}

export interface WorkflowOptions extends WorkflowDescription {
  slug: string;
  name?: string;
  /** Goes up when a change would break the runs under way: the old version stays for them. */
  version?: number;
  trigger: WorkflowTrigger;
  input: z.ZodType;
  /** True by default: the undos of its steps run when the run fails. */
  rollbackOnFailure?: boolean;
  /**
   * One run at a time: `true` for the whole workflow, or by the value of a field of its input
   * (`"equipmentId"`, `"order.id"`). What it read is still true when it writes.
   */
  oneAtATime?: boolean | string;
}

/**
 * What a class decorated with `@Workflow` does: its code, whose steps are its methods decorated
 * `@Step`, the rest of the engine imported.
 */
export interface WorkflowRun<Input = unknown, Output = unknown> {
  run(input: Input): Promise<Output>;
}

export const WorkflowMetadata = DiscoveryService.createDecorator<WorkflowOptions>();

/**
 * A workflow: a provider of its module, which may inject what it needs. The engine finds it when
 * the app starts, in the modules the app imports.
 */
export function Workflow(options: WorkflowOptions) {
  return applyDecorators(Injectable(), WorkflowMetadata(options));
}

/**
 * The label and the documentation of the route of a workflow, as its decorator says them when the
 * app starts: `@ApiOperation(operationOf(CreateOrderWorkflow))`. Read there, not copied into the
 * controller, so that what the editor writes in the decorator reaches the OpenAPI of the route.
 */
export function operationOf(workflow: Type<WorkflowRun>): {
  summary?: string;
  description?: string;
} {
  const options = Reflect.getMetadata(WorkflowMetadata.KEY, workflow) as
    | WorkflowOptions
    | undefined;
  return {
    ...(options?.name === undefined ? {} : { summary: options.name }),
    ...(options?.description === undefined ? {} : { description: options.description }),
  };
}

/** The events a module declares, with `WorkflowsModule.forFeature`. */
export const EventsMetadata = DiscoveryService.createDecorator<readonly EventDefinition[]>();
