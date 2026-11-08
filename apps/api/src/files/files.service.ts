import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { type Db, files } from "@repo/db";
import type { UploadedFile } from "@repo/schemas";
import {
  deleteFile,
  type FileRejection,
  FileRejectedError,
  openFile,
  type Storage,
  storeFile,
} from "@repo/storage";
import { eq } from "drizzle-orm";

import { DB } from "#src/database";
import { cleanFilename } from "#src/files/clean-filename";
import { STORAGE } from "#src/storage";

const rejections: Record<FileRejection, () => Error> = {
  "unsupported-type": () => new UnsupportedMediaTypeException("This type of file is not accepted"),
  "too-large": () => new PayloadTooLargeException("The file is too large"),
  "invalid-image": () => new BadRequestException("The image could not be read"),
};

function toUploadedFile(row: typeof files.$inferSelect): UploadedFile {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

@Injectable()
export class FilesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
  ) {}

  /** Checks and stores the content, then records the file; the id is the storage key. */
  async upload(content: Readable, filename: string): Promise<UploadedFile> {
    const id = randomUUID();
    const stored = await storeFile(this.storage, id, content, filename).catch((error: unknown) => {
      throw error instanceof FileRejectedError ? rejections[error.reason]() : error;
    });
    try {
      const [row] = await this.db
        .insert(files)
        .values({ id, filename: cleanFilename(filename, stored.contentType), ...stored })
        .returning();
      return toUploadedFile(row!);
    } catch (error) {
      await deleteFile(this.storage, id);
      throw error;
    }
  }

  async open(fileId: string) {
    const file = await this.db.query.files.findFirst({ where: { id: fileId } });
    const content = file && (await openFile(this.storage, file.id));
    if (!file || !content) {
      throw new NotFoundException();
    }
    return { file, content };
  }

  /** Removes a file stored for a request that failed afterwards. */
  async remove(fileId: string) {
    await this.db.delete(files).where(eq(files.id, fileId));
    await deleteFile(this.storage, fileId);
  }
}
