import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { type AppEnv, ENV } from "#src/env";

const app = configureApp(
  await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true }),
);
app.enableShutdownHooks();
const { PORT, HOST } = app.get<AppEnv>(ENV);
await app.listen(PORT, HOST);
