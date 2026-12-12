import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PinoInstrumentation } from "@opentelemetry/instrumentation-pino";
import { startNodeSdk } from "@opentelemetry/sdk-node";

import { TELEMETRY } from "#src/instance";
import { telemetryOptions, traced } from "#src/telemetry-options";

// Started by main.ts before the rest of the app: its instrumentations patch `http` and pino as they
// load. It imports nothing that loads them. OTEL_SDK_DISABLED=true leaves it off (the SDK reads it).
const sdk = startNodeSdk({
  ...telemetryOptions(process.env),
  instrumentations: [
    new HttpInstrumentation({ ignoreIncomingRequestHook: (request) => !traced(request) }),
    // The fields of the specification on each line written in a trace: trace_id, span_id,
    // trace_flags. And the lines to the OpenTelemetry logs, where they are exported.
    new PinoInstrumentation(),
  ],
});
TELEMETRY.shutdown = () => sdk.shutdown();
