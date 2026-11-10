import { Module } from "@nestjs/common";
import { TerminusModule } from "@nestjs/terminus";

import { HealthController } from "#src/health/health.controller";

@Module({
  // Off: the probes log why a dependency is down; Terminus would log the failure again,
  // without the cause.
  imports: [TerminusModule.forRoot({ logger: false })],
  controllers: [HealthController],
})
export class HealthModule {}
