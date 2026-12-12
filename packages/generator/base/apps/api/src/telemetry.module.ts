import { Module, type OnApplicationShutdown } from "@nestjs/common";

import { TELEMETRY } from "#src/instance";

/** Sends what the telemetry still holds, the last log lines and traces, as the app stops. */
@Module({})
export class TelemetryModule implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await TELEMETRY.shutdown();
  }
}
