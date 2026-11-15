import { Controller, Get } from "@nestjs/common";
import { HealthCheck, HealthCheckService } from "@nestjs/terminus";

@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthCheckService) {}

  // Add one indicator per service the app depends on, as apps/api does.
  @Get()
  @HealthCheck()
  checkHealth() {
    return this.health.check([]);
  }
}
