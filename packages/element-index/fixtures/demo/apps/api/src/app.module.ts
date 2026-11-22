import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { createLoggerOptions } from "@repo/logger";
import { LoggerModule } from "nestjs-pino";

import { AccountsModule } from "#src/accounts/accounts.module";
import { AdminModule } from "#src/admin/admin.module";
import { BillingModule } from "#src/billing/billing.module";
import { DatabaseModule } from "#src/database";
import { type ApiEnv, ENV, EnvModule } from "#src/env";
import { HealthModule } from "#src/health/health.module";
import { OpsModule } from "#src/ops/ops.module";
import { OrdersModule } from "#src/orders/orders.module";
import { ValkeyModule } from "#src/valkey";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [
    EnvModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: ApiEnv) => ({ pinoHttp: createLoggerOptions(env.LOG_LEVEL) }),
    }),
    DatabaseModule,
    ValkeyModule,
    WorkflowsModule,
    HealthModule,
    AdminModule,
    OrdersModule,
    BillingModule,
    AccountsModule,
    OpsModule,
  ],
  providers: [
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },
  ],
})
export class AppModule {}
