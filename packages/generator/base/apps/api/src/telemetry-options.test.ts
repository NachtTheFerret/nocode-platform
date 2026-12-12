import { describe, expect, it } from "vitest";

import { IDENTITY } from "#src/identity";
import { INSTANCE } from "#src/instance";
import { exported, telemetryOptions, traced, UNEXPORTED } from "#src/telemetry-options";

describe("the options of OpenTelemetry", () => {
  it("sends nothing anywhere unless an OTEL_* variable says where", () => {
    const options = telemetryOptions({});

    // Traces still made, for the trace_id of the log lines, but kept nowhere.
    expect(options.spanProcessors).toEqual([UNEXPORTED]);
    expect(options.metricReaders).toEqual([]);
    expect(options.logRecordProcessors).toEqual([]);
    expect(options.logLevel).toBe("warn");
  });

  it("lets the SDK read the variables of a signal that goes somewhere", () => {
    const all = telemetryOptions({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318" });
    expect([all.spanProcessors, all.metricReaders, all.logRecordProcessors]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);

    const logs = { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "http://collector:4318/v1/logs" };
    expect(["TRACES", "METRICS", "LOGS"].map((signal) => exported(signal as "LOGS", logs))).toEqual(
      [false, false, true],
    );
    // An exporter named for a signal, `console` say, is the SDK's to read.
    expect(exported("TRACES", { OTEL_TRACES_EXPORTER: "console" })).toBe(true);
    expect(telemetryOptions({ OTEL_LOG_LEVEL: "debug" }).logLevel).toBe("debug");
  });

  it("names the service after the app and the instance after this process", () => {
    expect(telemetryOptions({}).resourceAttributes).toEqual({
      "service.name": IDENTITY.id,
      "service.instance.id": INSTANCE.id,
    });
    // The environment names the service: the SDK reads it.
    for (const env of [
      { OTEL_SERVICE_NAME: "shop-api" },
      { OTEL_RESOURCE_ATTRIBUTES: "deployment.environment.name=staging,service.name=shop-api" },
    ]) {
      expect(telemetryOptions(env).resourceAttributes).toEqual({
        "service.instance.id": INSTANCE.id,
      });
    }
  });

  it("opens no trace for the health checks and the admin API", () => {
    expect(traced({ url: "/orders/12?email=a@b.c" })).toBe(true);
    expect(traced({ url: "/health" })).toBe(false);
    expect(traced({ url: "/admin/v1/logs?after=3" })).toBe(false);
    expect(traced({ url: "/administrators" })).toBe(true);
  });
});
