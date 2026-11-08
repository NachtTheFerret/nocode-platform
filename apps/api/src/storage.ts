import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createStorage, type Storage } from "@repo/storage";

import { type ApiEnv, ENV } from "#src/env";

export const STORAGE = Symbol("STORAGE");

@Global()
@Module({
  providers: [{ provide: STORAGE, inject: [ENV], useFactory: (env: ApiEnv) => createStorage(env) }],
  exports: [STORAGE],
})
export class StorageModule implements OnApplicationShutdown {
  constructor(@Inject(STORAGE) private readonly storage: Storage) {}

  onApplicationShutdown() {
    this.storage.client.destroy();
  }
}
