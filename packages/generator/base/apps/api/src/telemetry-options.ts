import type { IncomingMessage } from "node:http";

import type { StartSdkFromEnvOptions } from "@opentelemetry/sdk-node";

import { IDENTITY } from "#src/identity";
import { INSTANCE } from "#src/instance";

// OpenTelemetry, the standard of the logs, the traces and the metrics.
// Its SDK reads the standard OTEL_* variables; these options only set what they leave open.

type Signal = "TRACES" | "METRICS" | "LOGS";
type Env = Record<string, string | undefined>;
type SpanProcessor = NonNullable<StartSdkFromEnvOptions["spanProcessors"]>[number];

/**
 * Whether a signal goes somewhere: an OTLP endpoint for it or for all, or an exporter named for it
 * (`otlp`, `console`, `none`, which the SDK reads itself). Without any, the SDK would send to
 * localhost and warn of each failure: nothing leaves instead.
 */
export function exported(signal: Signal, env: Env) {
  return Boolean(
    env.OTEL_EXPORTER_OTLP_ENDPOINT ||
    env[`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`] ||
    env[`OTEL_${signal}_EXPORTER`],
  );
}

/**
 * Traces that go nowhere: each request still gets its trace, whose `trace_id` the log lines
 * carry, and a caller's `traceparent` is still continued.
 */
export const UNEXPORTED: SpanProcessor = {
  onStart() {},
  onEnd() {},
  forceFlush: async () => {},
  shutdown: async () => {},
};

/** Docker checks the health every 10 s, the platform reads the admin API: no trace of either. */
export function traced(request: Pick<IncomingMessage, "url">) {
  const path = request.url?.split("?")[0] ?? "";
  return !(path === "/health" || path.startsWith("/admin/"));
}

/** The options of the SDK from the environment, but its instrumentations. */
export function telemetryOptions(env: Env): StartSdkFromEnvOptions {
  // service.name is the app's id, unless the environment names it.
  const named =
    env.OTEL_SERVICE_NAME !== undefined ||
    /(^|,)\s*service\.name\s*=/.test(env.OTEL_RESOURCE_ATTRIBUTES ?? "");
  return {
    // The SDK's own warnings only, unless OTEL_LOG_LEVEL asks more: its "info" would fill the log.
    logLevel: env.OTEL_LOG_LEVEL ?? "warn",
    resourceAttributes: {
      ...(named ? {} : { "service.name": IDENTITY.id }),
      "service.instance.id": INSTANCE.id,
    },
    ...(exported("TRACES", env) ? {} : { spanProcessors: [UNEXPORTED] }),
    ...(exported("METRICS", env) ? {} : { metricReaders: [] }),
    ...(exported("LOGS", env) ? {} : { logRecordProcessors: [] }),
  };
}
