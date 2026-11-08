import type { UploadedFile } from "@repo/schemas";
import type { StorageEngine } from "multer";

import type { FilesService } from "#src/files/files.service";

/** What the controller receives for an upload: the file as recorded by FilesService. */
export type Upload = Express.Multer.File & { uploaded: UploadedFile };

/**
 * Multer storage engine that hands the upload stream to FilesService, without a temporary copy
 * on disk: a document goes to the storage as it arrives, an image once read whole for sharp.
 */
export class UploadStorage implements StorageEngine {
  constructor(private readonly files: FilesService) {}

  _handleFile(
    _request: unknown,
    file: Express.Multer.File,
    callback: (error?: unknown, info?: Partial<Upload>) => void,
  ) {
    this.files.upload(file.stream, file.originalname).then(
      (uploaded) => callback(null, { uploaded }),
      (error: unknown) => callback(error),
    );
  }

  _removeFile(_request: unknown, file: Upload, callback: (error: Error | null) => void) {
    this.files.remove(file.uploaded.id).then(
      () => callback(null),
      (error: Error) => callback(error),
    );
  }
}
