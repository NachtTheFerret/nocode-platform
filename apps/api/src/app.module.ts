import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { createLoggerOptions } from "@repo/logger";
import { LoggerModule } from "nestjs-pino";

import { DatabaseModule } from "#src/database";
import { type ApiEnv, ENV, EnvModule } from "#src/env";
import { HealthModule } from "#src/health/health.module";
import { ProjectsModule } from "#src/projects/projects.module";
// feature:queue
import { ValkeyModule } from "#src/valkey";
// end feature:queue
// feature:workflow
import { WorkflowsModule } from "#src/workflows/workflows.module";
// end feature:workflow

@Module({
  imports: [
    EnvModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: ApiEnv) => ({ pinoHttp: createLoggerOptions(env.LOG_LEVEL) }),
    }),
    DatabaseModule,
    // feature:queue
    ValkeyModule,
    // end feature:queue
    // feature:workflow
    WorkflowsModule,
    // end feature:workflow
    HealthModule,
    ProjectsModule,
  ],
  providers: [
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },
  ],
})
export class AppModule {}
