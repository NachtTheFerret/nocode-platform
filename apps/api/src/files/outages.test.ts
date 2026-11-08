import { createHash } from "node:crypto";

import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import type { INestApplication } from "@nestjs/common";
import { createDb } from "@repo/db";
import { createStorage, ensureBucket, type Storage } from "@repo/storage";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// feature:auth
import { AuthGuard } from "#src/auth/auth.guard";
// end feature:auth
import { DB } from "#src/database";
import { apiEnv } from "#src/env";
import { STORAGE } from "#src/storage";
import { apiClient, expectHealthDown, nowhere, startApp } from "#src/testing";

/** A PNG no other test uploads, recognized in the bucket by its MD5 (the ETag of a PUT). */
async function uniquePng() {
  const png = await sharp({
    create: {
      width: 31,
      height: 17,
      channels: 3,
      background: `#${crypto.randomUUID().slice(0, 6)}`,
    },
  })
    .png()
    .toBuffer();
  return { png, etag: `"${createHash("md5").update(png).digest("hex")}"` };
}

async function bucketHolds(storage: Storage, etag: string) {
  let token: string | undefined;
  do {
    const page = await storage.client.send(
      new ListObjectsV2Command({ Bucket: storage.bucket, ContinuationToken: token }),
    );
    if (page.Contents?.some((object) => object.ETag === etag)) {
      return true;
    }
    token = page.NextContinuationToken;
  } while (token);
  return false;
}

describe("with Postgres down", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({
      override: (builder) =>
        builder
          .overrideProvider(DB)
          .useValue(createDb(`postgres://app_rw:x@${nowhere}/app`))
          // feature:auth
          // Sessions live in the database too: the upload goes through, to see what it leaves.
          .overrideProvider(AuthGuard)
          .useValue({ canActivate: () => true }),
      // end feature:auth
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it("removes from the storage a file it could not record", async () => {
    const storage = app.get<Storage>(STORAGE);
    await ensureBucket(storage);
    const { png, etag } = await uniquePng();
    await request(app.getHttpServer()).post("/files").attach("file", png, "photo.png").expect(500);
    expect(await bucketHolds(storage, etag)).toBe(false);
  });
});

describe("with the storage down", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({
      override: (builder) =>
        builder
          .overrideProvider(STORAGE)
          .useValue(createStorage({ ...apiEnv(), S3_ENDPOINT: `http://${nowhere}` })),
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it("says so in /health with a 503", async () => {
    await expectHealthDown(app, "storage");
  });

  it("fails an upload with a 500, and keeps answering", async () => {
    const { png } = await uniquePng();
    const api = await apiClient(app);
    await api.post("/files").attach("file", png, "photo.png").expect(500);
    // An unknown file is looked up in the database only.
    await request(app.getHttpServer()).get(`/files/${crypto.randomUUID()}/content`).expect(404);
  });
});
