import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { crc32 } from "node:zlib";

import { HeadObjectCommand, ListMultipartUploadsCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createStorage, deleteFile, ensureBucket, openFile } from "./client";
import { storageEnv } from "./env";
import { FileRejectedError, storeFile, type StoreFileOptions } from "./store";

const storage = createStorage(storageEnv());
const keys: string[] = [];

function newKey() {
  const key = crypto.randomUUID();
  keys.push(key);
  return key;
}

function store(content: Buffer, filename: string, options?: StoreFileOptions) {
  return storeFile(storage, newKey(), Readable.from([content]), filename, options);
}

/** The content in 64 KB chunks, as a request delivers it; "cut off" fails after the last one. */
function chunked(content: Buffer, end: "complete" | "cut off" = "complete") {
  let offset = 0;
  return new Readable({
    read() {
      if (offset < content.length) {
        this.push(content.subarray(offset, (offset += 64 * 1024)));
      } else if (end === "cut off") {
        this.destroy(new Error("Request aborted"));
      } else {
        this.push(null);
      }
    },
  });
}

/** No object, and no multipart upload left open (its parts would take space for nothing). */
async function expectNothingStored(key: string) {
  await expect(
    storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key })),
  ).rejects.toThrow();
  const { Uploads } = await storage.client.send(
    new ListMultipartUploadsCommand({ Bucket: storage.bucket, Prefix: key }),
  );
  expect(Uploads ?? []).toEqual([]);
}

async function rejection(promise: Promise<unknown>) {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(FileRejectedError);
  return (error as FileRejectedError).reason;
}

const png = await sharp({
  create: { width: 64, height: 32, channels: 3, background: "#e11d48" },
})
  .png()
  .toBuffer();
/** A PNG chunk: length, type, data and the CRC of type and data. */
function chunk(type: string, data: Buffer) {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** `png` with chunks inserted after its header (8 bytes of signature, 25 of IHDR chunk). */
function withChunksAfterHeader(...chunks: Buffer[]) {
  return Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)]);
}

/** `png` whose header claims another size; its pixels stay those of 64 × 32. */
function claimingSize(width: number, height: number) {
  const header = Buffer.from(png.subarray(16, 29));
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([png.subarray(0, 8), chunk("IHDR", header), png.subarray(33)]);
}

// The smallest file file-type recognizes as a PDF is its header.
const pdf = Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n", "latin1");

beforeAll(async () => {
  await ensureBucket(storage);
});

afterAll(async () => {
  await Promise.all(keys.map((key) => deleteFile(storage, key)));
  storage.client.destroy();
});

describe("storeFile", () => {
  it("stores an image with its dimensions, whatever its name", async () => {
    const key = newKey();
    const stored = await storeFile(storage, key, Readable.from([png]), "photo.txt");
    expect(stored).toEqual({ contentType: "image/png", bytes: png.length, width: 64, height: 32 });

    const file = await openFile(storage, key);
    expect(await buffer(file!)).toEqual(png);
  });

  it("refuses an image that does not decode", async () => {
    expect(await rejection(store(png.subarray(0, 120), "photo.png"))).toBe("invalid-image");
  });

  // As big a picture as imgproxy takes; told from the header, before decoding.
  it("refuses an image above 50 megapixels as too large", async () => {
    expect(await rejection(store(claimingSize(8000, 8000), "photo.png"))).toBe("too-large");
  });

  // An animated PNG is a PNG to the browser: its file input offers it as one.
  it("stores an animated PNG as a PNG", async () => {
    const animation = Buffer.alloc(8);
    animation.writeUInt32BE(1, 0);
    const frame = Buffer.alloc(26);
    frame.writeUInt32BE(64, 4);
    frame.writeUInt32BE(32, 8);
    const apng = withChunksAfterHeader(chunk("acTL", animation), chunk("fcTL", frame));
    expect(await store(apng, "animation.png")).toMatchObject({
      contentType: "image/png",
      width: 64,
      height: 32,
    });
  });

  it.each([
    ["an image", "photo.png", "maxImageBytes"],
    ["a document", "report.pdf", "maxFileBytes"],
  ] as const)(
    "takes %s of exactly the size limit, not one byte more",
    async (_name, filename, limit) => {
      const content = filename.endsWith(".png") ? png : pdf;
      await expect(store(content, filename, { [limit]: content.length })).resolves.toMatchObject({
        bytes: content.length,
      });
      expect(await rejection(store(content, filename, { [limit]: content.length - 1 }))).toBe(
        "too-large",
      );
    },
  );

  it("streams a document, typed from its content", async () => {
    const stored = await store(pdf, "report.bin");
    expect(stored).toEqual({
      contentType: "application/pdf",
      bytes: pdf.length,
      width: null,
      height: null,
    });
  });

  it("refuses a document above the file size limit and leaves nothing behind", async () => {
    const key = newKey();
    // Past the 5 MB of the first part: the multipart upload has started when the limit hits.
    const big = Buffer.concat([pdf, Buffer.alloc(7 * 1024 * 1024, " ")]);
    const reason = await rejection(
      storeFile(storage, key, chunked(big), "report.pdf", { maxFileBytes: 6 * 1024 * 1024 }),
    );
    expect(reason).toBe("too-large");
    await expectNothingStored(key);
  });

  // multer destroys the file stream with an error when the client goes away.
  describe.each([
    ["a small document", Buffer.concat([pdf, Buffer.alloc(64 * 1024, " ")]), "report.pdf"],
    [
      "a document past the first part",
      Buffer.concat([pdf, Buffer.alloc(7 * 1024 * 1024, " ")]),
      "report.pdf",
    ],
    ["an image", png, "photo.png"],
  ])("when the client cuts off the upload of %s", (_name, content, filename) => {
    it("fails with the error of the stream, without crashing, and stores nothing", async () => {
      const key = newKey();
      await expect(storeFile(storage, key, chunked(content, "cut off"), filename)).rejects.toThrow(
        "Request aborted",
      );
      await expectNothingStored(key);
    });
  });

  it("accepts UTF-8 text with a text extension", async () => {
    const stored = await store(Buffer.from("name,price\nmug,14.50\n"), "prices.csv");
    expect(stored.contentType).toBe("text/csv; charset=utf-8");
  });

  // imgproxy would serve an SVG stored as text, whatever its name.
  it.each(["logo.svg", "page.html", "notes.txt", "readme.md"])(
    "refuses markup, such as SVG, named %s",
    async (filename) => {
      const page = Buffer.from(
        "﻿\n  <svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
      );
      expect(await rejection(store(page, filename))).toBe("unsupported-type");
    },
  );

  it("stores as a text a file of spaces only", async () => {
    const stored = await store(Buffer.from("  \n\n"), "notes.md");
    expect(stored.contentType).toBe("text/markdown; charset=utf-8");
  });

  it("refuses markup after more spaces than the content check reads", async () => {
    const page = Buffer.from(`${" ".repeat(5000)}<svg xmlns='http://www.w3.org/2000/svg'/>`);
    expect(await rejection(store(page, "notes.txt"))).toBe("unsupported-type");
  });

  // Bytes the check of a text refuses, an executable among them.
  it.each([
    ["an executable", Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])],
    ["binary content", Buffer.from("notes\0\x01")],
    ["text in another encoding", Buffer.from("café au lait", "latin1")],
  ])("refuses %s under the name of a text", async (_name, content) => {
    expect(await rejection(store(content, "notes.txt"))).toBe("unsupported-type");
  });

  it("stores as a text a text whose first bytes look like the signature of another type", async () => {
    const stored = await store(Buffer.from("MZ-1;Mazda\nMX-5;Mazda\n"), "cars.csv");
    expect(stored.contentType).toBe("text/csv; charset=utf-8");
  });
});

describe("openFile", () => {
  it("returns undefined for a missing key", async () => {
    expect(await openFile(storage, crypto.randomUUID())).toBeUndefined();
  });
});
