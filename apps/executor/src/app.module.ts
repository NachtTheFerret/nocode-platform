import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { TerminusModule } from "@nestjs/terminus";
import { createLoggerOptions } from "@repo/logger";
import { LoggerModule } from "nestjs-pino";

import { type AppEnv, ENV, EnvModule } from "#src/env";
import { HealthController } from "#src/health.controller";
import { LanguageServerGateway } from "#src/language-server.gateway";
import { SecretGuard } from "#src/secret";
import { WorkspacesController } from "#src/workspaces.controller";
import { WorkspacesService } from "#src/workspaces.service";

@Module({
  imports: [
    EnvModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: AppEnv) => ({ pinoHttp: createLoggerOptions(env.LOG_LEVEL) }),
    }),
    TerminusModule,
  ],
  controllers: [HealthController, WorkspacesController],
  providers: [
    WorkspacesService,
    LanguageServerGateway,
    SecretGuard,
    // @Body({ schema }) validates, @SerializeOptions({ schema }) shapes responses.
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },
  ],
})
export class AppModule {}
