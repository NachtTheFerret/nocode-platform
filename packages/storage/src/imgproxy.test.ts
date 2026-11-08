import { Readable } from "node:stream";

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { imageUrl } from "@repo/files";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createStorage, deleteFile, ensureBucket } from "./client";
import { storageEnv } from "./env";
import { storeFile } from "./store";

// The URLs of imgproxy are not signed: anyone can build one. It must serve the images of the
// files bucket at the widths of the presets, and nothing else. Port of docker/compose.yaml.
const imgproxy = "http://127.0.0.1:8080";
const storage = createStorage(storageEnv());
const key = crypto.randomUUID();
// The same image in another bucket, which the keys of imgproxy could read.
const other = `${storage.bucket}-other-${key.slice(0, 8)}`;

beforeAll(async () => {
  await ensureBucket(storage);
  const png = await sharp({
    create: { width: 800, height: 400, channels: 3, background: "#336699" },
  })
    .png()
    .toBuffer();
  await storeFile(storage, key, Readable.from([png]), "photo.png");
  await storage.client.send(new CreateBucketCommand({ Bucket: other }));
  await storage.client.send(new PutObjectCommand({ Bucket: other, Key: key, Body: png }));
});

afterAll(async () => {
  await deleteFile(storage, key);
  await storage.client.send(new DeleteObjectCommand({ Bucket: other, Key: key }));
  await storage.client.send(new DeleteBucketCommand({ Bucket: other }));
  storage.client.destroy();
});

describe("imgproxy", () => {
  it("serves a stored image at the width of a preset", async () => {
    const response = await fetch(imageUrl(imgproxy, key, 320));
    expect(response.status).toBe(200);
    const { width } = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect(width).toBe(320);
  });

  it.each([
    ["processing options outside the presets", `rs:fit:4000:0/plain/${key}`],
    ["an image of another bucket", `w320/plain/s3://${other}/${key}`],
  ])("refuses %s", async (_name, path) => {
    const response = await fetch(`${imgproxy}/_/${path}`);
    expect(response.ok).toBe(false);
  });
});
