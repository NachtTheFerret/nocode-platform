import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createMailer, type Mailer } from "@repo/email";

import { type ApiEnv, ENV } from "#src/env";

export const MAILER = Symbol("MAILER");

@Global()
@Module({
  providers: [{ provide: MAILER, inject: [ENV], useFactory: (env: ApiEnv) => createMailer(env) }],
  exports: [MAILER],
})
export class EmailModule implements OnApplicationShutdown {
  constructor(@Inject(MAILER) private readonly mailer: Mailer) {}

  onApplicationShutdown() {
    this.mailer.close();
  }
}
