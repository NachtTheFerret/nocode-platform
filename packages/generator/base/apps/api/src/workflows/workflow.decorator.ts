import { applyDecorators, Injectable } from "@nestjs/common";
import { DiscoveryService } from "@nestjs/core";
import type { EventDefinition, WorkflowContext, WorkflowTrigger } from "@repo/workflow";
import type { z } from "zod";

export interface WorkflowOptions {
  slug: string;
  name?: string;
  /** Goes up when a change would break the runs under way: the old version stays for them. */
  version?: number;
  trigger: WorkflowTrigger;
  input: z.ZodType;
  /** True by default: the undos of its steps run when the run fails. */
  rollbackOnFailure?: boolean;
}

/** What a class decorated with `@Workflow` does: the steps of the workflow. */
export interface WorkflowRun<Input = unknown, Output = unknown> {
  run(ctx: WorkflowContext, input: Input): Promise<Output>;
}

export const WorkflowMetadata = DiscoveryService.createDecorator<WorkflowOptions>();

/**
 * A workflow: a provider of its module, which may inject what it needs. The engine finds it when
 * the app starts, in the modules the app imports.
 */
export function Workflow(options: WorkflowOptions) {
  return applyDecorators(Injectable(), WorkflowMetadata(options));
}

/** The events a module declares, with `WorkflowsModule.forFeature`. */
export const EventsMetadata = DiscoveryService.createDecorator<readonly EventDefinition[]>();
