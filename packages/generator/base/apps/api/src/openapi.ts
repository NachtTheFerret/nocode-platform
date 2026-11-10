import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { NestFactory } from "@nestjs/core";

import { AppModule } from "#src/app.module";
import { createOpenApiDocument } from "#src/app.setup";

// Preview mode builds the module graph without instantiating providers, so
// describing the API needs none of the services it connects to.
const app = await NestFactory.create(AppModule, { preview: true, logger: false });
const document = createOpenApiDocument(app);
await writeFile(
  join(import.meta.dirname, "..", "openapi.json"),
  `${JSON.stringify(document, null, 2)}\n`,
);
await app.close();
