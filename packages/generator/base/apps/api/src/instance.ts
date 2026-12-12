import { randomUUID } from "node:crypto";

/**
 * This process of the app, as its telemetry and its admin API name it: several instances of one
 * app behind a load balancer each answer for themselves (`service.instance.id` of OpenTelemetry).
 */
export const INSTANCE = { id: randomUUID(), startedAt: new Date() } as const;

/**
 * What flushes and stops the telemetry, set by telemetry.ts once it started; nothing in the tests,
 * which do not start it. TelemetryModule calls it when the app shuts down.
 */
export const TELEMETRY = { shutdown: async (): Promise<void> => {} };
