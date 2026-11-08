import { type AddressInfo, connect } from "node:net";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import type { INestApplication } from "@nestjs/common";
import { type Db, files } from "@repo/db";
import { deleteFile, ensureBucket, type Storage } from "@repo/storage";
import { count, eq } from "drizzle-orm";
import sharp from "sharp";
import request, { type Agent } from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DB } from "#src/database";
import { FilesService } from "#src/files/files.service";
import { STORAGE } from "#src/storage";
import { apiClient, startApp } from "#src/testing";
// feature:auth
import { signIn } from "#src/testing";
// end feature:auth

let app: INestApplication;
let api: Agent;
// feature:auth
let cookie: string;
// end feature:auth
const uploaded: string[] = [];

beforeAll(async () => {
  app = await startApp();
  await ensureBucket(app.get<Storage>(STORAGE));
  api = await apiClient(app);
  // feature:auth
  cookie = await signIn(app);
  // end feature:auth
});

afterAll(async () => {
  await Promise.all(uploaded.map((id) => app.get(FilesService).remove(id)));
  await app?.close();
});

const png = await sharp({
  create: { width: 120, height: 80, channels: 3, background: "#0ea5e9" },
})
  .png()
  .toBuffer();
const pdf = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

function upload(content: Buffer, filename: string) {
  return api.post("/files").attach("file", content, filename);
}

/** Sends the start of an upload, then drops the connection, as a closed browser tab does. */
async function cutOffUpload(content: Buffer, filename: string) {
  const service = app.get(FilesService);
  const upload = service.upload.bind(service);
  const failed = Promise.withResolvers<void>();
  vi.spyOn(service, "upload").mockImplementationOnce(async (...args) => {
    const result = upload(...args);
    result.then(
      () => failed.reject(new Error("Stored, though the client went away")),
      () => failed.resolve(),
    );
    return result;
  });
  const server = app.getHttpServer();
  if (!server.listening) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  }
  const { port } = server.address() as AddressInfo;
  const socket = connect(port, "127.0.0.1");
  await new Promise((resolve) => socket.once("connect", resolve));
  const boundary = "cut-off";
  socket.write(
    [
      "POST /files HTTP/1.1",
      "Host: 127.0.0.1",
      // feature:auth
      `Cookie: ${cookie}`,
      // end feature:auth
      `Content-Type: multipart/form-data; boundary=${boundary}`,
      `Content-Length: ${20 * 1024 * 1024}`,
      "",
      `--${boundary}`,
      `Content-Disposition: form-data; name="file"; filename="${filename}"`,
      "Content-Type: application/octet-stream",
      "",
      "",
    ].join("\r\n"),
  );
  socket.write(content);
  await sleep(200);
  socket.destroy();
  // The upload fails, cleaned up: none waits for good, holding what it read.
  await Promise.race([
    failed.promise,
    sleep(5000).then(() => Promise.reject(new Error("The upload never ended"))),
  ]);
}

/** Rows of files by that name: other test files upload at the same time, so no global count. */
async function filesNamed(filename: string) {
  const [row] = await app
    .get<Db>(DB)
    .select({ count: count() })
    .from(files)
    .where(eq(files.filename, filename));
  return row!.count;
}

async function uploadOk(content: Buffer, filename: string) {
  const { body } = await upload(content, filename).expect(201);
  uploaded.push(body.id);
  return body;
}

describe("files", () => {
  it("stores an image with its dimensions and serves it inline", async () => {
    const file = await uploadOk(png, "Photo de l'été.png");
    expect(file).toMatchObject({
      filename: "Photo de l'été.png",
      contentType: "image/png",
      bytes: png.length,
      width: 120,
      height: 80,
    });

    const response = await request(app.getHttpServer())
      .get(`/files/${file.id}/content`)
      .expect(200);
    expect(response.body).toEqual(png);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(response.headers["content-security-policy"]).toMatch(/^sandbox/);
    // The browser keeps to the type the API detected, never one it guesses.
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-disposition"]).toBe(
      // RFC 8187 allows no ' there: browsers would drop that name for the ASCII one.
      `inline; filename="Photo de l'_t_.png"; filename*=UTF-8''Photo%20de%20l%27%C3%A9t%C3%A9.png`,
    );
  });

  it("names a file after its content, whatever its name says", async () => {
    const report = await uploadOk(pdf, "report.cmd");
    expect(report.filename).toBe("report.pdf");
  });

  it("serves a PDF inline and other documents as downloads", async () => {
    const report = await uploadOk(pdf, "report.pdf");
    const prices = await uploadOk(Buffer.from("name,price\nmug,14.50\n"), "prices.csv");

    const pdfResponse = await request(app.getHttpServer()).get(`/files/${report.id}/content`);
    expect(pdfResponse.headers["content-disposition"]).toMatch(/^inline;/);
    const csvResponse = await request(app.getHttpServer()).get(`/files/${prices.id}/content`);
    expect(csvResponse.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(csvResponse.headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("answers 503, kept by no cache, when the storage fails before the first byte", async () => {
    const file = await uploadOk(png, "photo.png");
    const service = app.get(FilesService);
    const open = service.open.bind(service);
    vi.spyOn(service, "open").mockImplementationOnce(async (id) => {
      const opened = await open(id);
      opened.content.destroy();
      // As a storage that resets the connection once it answered GetObject.
      const content = new Readable({
        read() {
          this.destroy(new Error("socket hang up"));
        },
      });
      return { ...opened, content };
    });
    const response = await request(app.getHttpServer())
      .get(`/files/${file.id}/content`)
      .expect(503);
    expect(response.headers["cache-control"]).toBeUndefined();
  });

  it.each([
    ["a document", Buffer.concat([pdf, Buffer.alloc(256 * 1024, " ")]), "pdf"],
    ["an image", png, "png"],
  ])(
    "keeps running when the client goes away during the upload of %s",
    async (_name, content, extension) => {
      const filename = `cut-off-${crypto.randomUUID()}.${extension}`;
      await cutOffUpload(content, filename);
      await request(app.getHttpServer()).get(`/files/${crypto.randomUUID()}/content`).expect(404);
      expect(await filesNamed(filename)).toBe(0);
    },
  );

  it("refuses a type that is not accepted", async () => {
    await upload(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "logo.svg").expect(415);
  });

  it("refuses an image that does not decode", async () => {
    await upload(png.subarray(0, 100), "photo.png").expect(400);
  });

  it("refuses an image above 10 MB", async () => {
    const big = Buffer.concat([png.subarray(0, 33), Buffer.alloc(11 * 1024 * 1024)]);
    await upload(big, "photo.png").expect(413);
  });

  // A request that is not multipart reaches the controller with no file; a field other than
  // `file` would stop at a limit of multer before.
  it("refuses a request without a file, saying where to put it", async () => {
    const { body } = await api.post("/files").send({}).expect(400);
    expect(body.message).toBe("Send the file in the `file` field");
  });

  it("answers 404 for an unknown file, and lets no cache keep the answer", async () => {
    const response = await request(app.getHttpServer())
      .get(`/files/${crypto.randomUUID()}/content`)
      .expect(404);
    // An error may not last, as with a storage down for a moment.
    expect(response.headers["cache-control"] ?? "").not.toMatch(/immutable|max-age/);
  });

  it("answers 400 for a file id that is not a UUID", async () => {
    await request(app.getHttpServer()).get("/files/photo.png/content").expect(400);
  });

  it("answers 404 when the file is recorded but gone from the storage", async () => {
    const file = await uploadOk(pdf, "report.pdf");
    await deleteFile(app.get<Storage>(STORAGE), file.id);
    await request(app.getHttpServer()).get(`/files/${file.id}/content`).expect(404);
  });
});
