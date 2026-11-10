import type {
  AdminRun,
  AdminRuns,
  AdminStep,
  AdminWorkflows,
  Project,
} from "#src/api/generated/api.schemas";

// What the tests of the pages make the API answer: a project with two environments, and the runs
// of one of them.

export const PROJECT = "0198f0b2-0000-7000-8000-000000000001";
export const LOCAL = "0198f0b2-0000-7000-8000-000000000002";
export const PRODUCTION = "0198f0b2-0000-7000-8000-000000000003";
export const RUN = "0198f0b2-0000-7000-8000-000000000004";

export const project: Project = {
  id: PROJECT,
  name: "Boutique",
  createdAt: "2026-11-10T09:00:00.000Z",
  environments: [
    {
      id: LOCAL,
      name: "Local",
      url: "http://localhost:3000",
      createdAt: "2026-11-10T09:00:00.000Z",
    },
    {
      id: PRODUCTION,
      name: "Production",
      url: "https://api.boutique.example",
      createdAt: "2026-11-10T09:01:00.000Z",
    },
  ],
};

export const workflows: AdminWorkflows = {
  workflows: [
    {
      slug: "fulfill-order",
      name: "fulfill-order",
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event", createdAt: null }],
      runs: { completed: 3, failed: 1 },
    },
  ],
};

const summary = {
  id: RUN,
  workflow: "fulfill-order",
  version: 1,
  status: "failed" as const,
  createdAt: "2026-11-10T10:00:00.000Z",
  finishedAt: "2026-11-10T10:00:01.200Z",
  wakeAt: null,
};

export const runs: AdminRuns = { runs: [summary], next: null };

export const run: AdminRun = {
  ...summary,
  input: { order_id: "o-1" },
  output: null,
  error: {
    name: "Error",
    message: "POST https://carrier.example/labels answered 500",
    stack: "Error: at label",
  },
  leaseUntil: null,
  steps: [
    {
      key: "reserve",
      kind: "step",
      status: "completed",
      attempts: 1,
      wakeAt: null,
      startedAt: "2026-11-10T10:00:00.000Z",
      finishedAt: "2026-11-10T10:00:00.040Z",
    },
    {
      key: "label",
      kind: "step",
      status: "failed",
      attempts: 3,
      wakeAt: null,
      startedAt: "2026-11-10T10:00:00.100Z",
      finishedAt: "2026-11-10T10:00:01.200Z",
    },
  ],
  truncated: false,
};

export const step: AdminStep = {
  ...run.steps[1]!,
  input: { url: "https://carrier.example/labels" },
  output: null,
  error: { name: "Error", message: "answered 500", stack: "Error: at label" },
  event: null,
  match: null,
  matchedOccurrenceId: null,
};
