import { Module } from "@nestjs/common";
import { TerminusModule } from "@nestjs/terminus";
import { createLoggerOptions } from "@repo/logger";
import { IntentsBitField } from "discord.js";
import { NecordModule } from "necord";
import { LoggerModule } from "nestjs-pino";

import { ClientErrors } from "#src/client-errors";
import { DatabaseModule } from "#src/database";
import { type BotEnv, ENV, EnvModule } from "#src/env";
import { HealthController } from "#src/health.controller";
import { ValkeyModule } from "#src/valkey";

@Module({
  imports: [
    EnvModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: BotEnv) => ({ pinoHttp: createLoggerOptions(env.LOG_LEVEL) }),
    }),
    NecordModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: BotEnv) => ({
        token: env.DISCORD_TOKEN,
        intents: [IntentsBitField.Flags.Guilds],
        development: env.DISCORD_DEV_GUILD_ID ? [env.DISCORD_DEV_GUILD_ID] : false,
      }),
    }),
    DatabaseModule,
    ValkeyModule,
    // Off: the probes log why a dependency is down; Terminus would log the failure again,
    // without the cause.
    TerminusModule.forRoot({ logger: false }),
  ],
  controllers: [HealthController],
  providers: [ClientErrors],
})
export class AppModule {}
