import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { createLoggerOptions } from "@repo/logger";
import { LoggerModule } from "nestjs-pino";

// feature:auth
import { AuthModule } from "#src/auth/auth.module";
// end feature:auth
import { DatabaseModule } from "#src/database";
// feature:email
import { EmailModule } from "#src/email";
// end feature:email
import { type ApiEnv, ENV, EnvModule } from "#src/env";
// feature:files
import { FilesModule } from "#src/files/files.module";
// end feature:files
import { HealthModule } from "#src/health/health.module";
// feature:files
import { StorageModule } from "#src/storage";
// end feature:files
// feature:queue
import { ValkeyModule } from "#src/valkey";
// end feature:queue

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
    // feature:files
    StorageModule,
    FilesModule,
    // end feature:files
    // feature:email
    EmailModule,
    // end feature:email
    // feature:auth
    AuthModule,
    // end feature:auth
    HealthModule,
  ],
  providers: [
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },
  ],
})
export class AppModule {}
