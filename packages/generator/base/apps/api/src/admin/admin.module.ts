import { Module } from "@nestjs/common";
import type { Db } from "@repo/db";
import { createAdmin } from "@repo/workflow/admin";

import { ADMIN, AdminController } from "#src/admin/admin.controller";
import { AdminKeyGuard } from "#src/admin/admin.guard";
import { DB } from "#src/database";

/** The admin API of the project: `/admin/v1`, behind ADMIN_API_KEY. */
@Module({
  controllers: [AdminController],
  providers: [
    { provide: ADMIN, inject: [DB], useFactory: (db: Db) => createAdmin(db) },
    AdminKeyGuard,
  ],
})
export class AdminModule {}
