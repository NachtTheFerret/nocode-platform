import { Module } from "@nestjs/common";
import { MulterModule } from "@nestjs/platform-express";
import { MAX_FILE_BYTES } from "@repo/files";

import { FilesController } from "#src/files/files.controller";
import { FilesService } from "#src/files/files.service";
import { UploadStorage } from "#src/files/upload.storage";

/**
 * Shares one FilesService between the upload storage of multer and the other modules:
 * MulterModule.registerAsync injects only from the modules it imports.
 */
@Module({
  providers: [FilesService],
  exports: [FilesService],
})
class FilesServiceModule {}

@Module({
  imports: [
    FilesServiceModule,
    MulterModule.registerAsync({
      imports: [FilesServiceModule],
      inject: [FilesService],
      useFactory: (files: FilesService) => ({
        storage: new UploadStorage(files),
        // Non-ASCII file names arrive in UTF-8, not Latin-1.
        defParamCharset: "utf8",
        limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0 },
      }),
    }),
  ],
  controllers: [FilesController],
  exports: [FilesServiceModule],
})
export class FilesModule {}
