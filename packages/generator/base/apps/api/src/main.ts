// OpenTelemetry first: it patches `http` and pino as they load. The app comes after it, in a chunk
// of its own, so that none of its packages loads before (an import would be hoisted).
import "#src/telemetry";

await import("#src/server");
