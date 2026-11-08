import { extname } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";

import { PutObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import {
  DOCUMENT_TYPES,
  IMAGE_TYPES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_PIXELS,
  TEXT_TYPES,
} from "@repo/files";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";

import type { Storage } from "./client";

export type FileRejection = "unsupported-type" | "too-large" | "invalid-image";

export class FileRejectedError extends Error {
  constructor(readonly reason: FileRejection) {
    super(`File rejected: ${reason}`);
  }
}

export interface StoredFile {
  contentType: string;
  bytes: number;
  /** Set for images only, after EXIF orientation. */
  width: number | null;
  height: number | null;
}

export interface StoreFileOptions {
  maxImageBytes?: number;
  maxFileBytes?: number;
}

// Enough for file-type to recognize every accepted format, Office documents included.
const SAMPLE_BYTES = 4100;

/**
 * Reads the start of an upload for type detection. The rest stays on the same iterator, so
 * that the stream is read once, from the first byte to the last.
 */
async function readHead(source: Readable) {
  const iterator: AsyncIterator<Buffer> = source[Symbol.asyncIterator]();
  const rest: AsyncIterable<Buffer> = { [Symbol.asyncIterator]: () => iterator };
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < SAMPLE_BYTES) {
    const { done, value } = await iterator.next();
    if (done) {
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  const head = Buffer.concat(chunks);
  return { head, sample: head.subarray(0, SAMPLE_BYTES), rest };
}

/**
 * The whole upload, from its first byte, failing as soon as it goes past `maxBytes`; an error
 * of the source, such as a client that goes away, goes through to whoever reads it.
 * `counted.bytes` tells how much went through.
 */
async function* withinLimit(
  head: Buffer,
  rest: AsyncIterable<Buffer>,
  maxBytes: number,
  counted = { bytes: 0 },
) {
  for (const part of [[head], rest]) {
    for await (const chunk of part) {
      counted.bytes += chunk.length;
      if (counted.bytes > maxBytes) {
        throw new FileRejectedError("too-large");
      }
      yield chunk;
    }
  }
}

function isUtf8Text(sample: Buffer) {
  if (sample.includes(0)) {
    return false;
  }
  try {
    // stream: true tolerates a character cut at the end of the sample.
    new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * SVG or HTML under the name of a text: imgproxy, with images, would serve it as an image. A
 * full sample of spaces may hide markup after it; a file shorter than the sample does not.
 */
function isMarkup(sample: Buffer) {
  const text = sample.toString("utf8");
  return /^\s*</.test(text) || (sample.length === SAMPLE_BYTES && /^\s*$/.test(text));
}

function textType(filename: string, sample: Buffer) {
  const extension = extname(filename).toLowerCase();
  const [type] =
    Object.entries(TEXT_TYPES).find(([, extensions]) => extensions.includes(extension)) ?? [];
  return type && isUtf8Text(sample) && !isMarkup(sample) ? `${type}; charset=utf-8` : undefined;
}

/**
 * Reads the size from the header, so that a picture too big is refused as such (sharp refuses
 * it as unreadable), then decodes every pixel: a truncated or forged image fails here, not in
 * imgproxy.
 */
async function checkImage(image: Buffer) {
  const invalid = () => {
    throw new FileRejectedError("invalid-image");
  };
  const { width, height, autoOrient } = await sharp(image, { limitInputPixels: false })
    .metadata()
    .catch(invalid);
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new FileRejectedError("too-large");
  }
  await sharp(image, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" })
    .stats()
    .catch(invalid);
  return autoOrient;
}

/** file-type tells an animated PNG apart; browsers and sharp take it as a PNG. */
function imageType(detected: string | undefined) {
  return detected === "image/apng" ? "image/png" : detected;
}

/**
 * Stores an uploaded file under `key` after checking its content: the type comes from the
 * bytes (or, for text, from the extension and a UTF-8 check), never from the client.
 * Images are read whole and checked by sharp; other files are streamed to the storage.
 */
export async function storeFile(
  { client, bucket }: Storage,
  key: string,
  source: Readable,
  filename: string,
  { maxImageBytes = MAX_IMAGE_BYTES, maxFileBytes = MAX_FILE_BYTES }: StoreFileOptions = {},
): Promise<StoredFile> {
  const { head, sample, rest } = await readHead(source);
  const detected = imageType((await fileTypeFromBuffer(sample))?.mime);

  if (detected && Object.hasOwn(IMAGE_TYPES, detected)) {
    const image = await buffer(withinLimit(head, rest, maxImageBytes));
    const { width, height } = await checkImage(image);
    await client.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: image, ContentType: detected }),
    );
    return { contentType: detected, bytes: image.length, width, height };
  }

  // An accepted document, or else a text: a CSV may begin with the signature of another type
  // ("MZ" of an executable), and a real executable does not pass the check of a text.
  const contentType =
    (detected && Object.hasOwn(DOCUMENT_TYPES, detected) ? detected : undefined) ??
    textType(filename, sample);
  if (!contentType) {
    throw new FileRejectedError("unsupported-type");
  }

  const counted = { bytes: 0 };
  // The upload reads this stream itself, so an error of the source or the size limit rejects
  // upload.done(), which aborts the multipart upload (past 5 MB) and leaves nothing behind.
  // Piped through another stream, such an error had no listener and crashed the process.
  const upload = new Upload({
    client,
    params: {
      Bucket: bucket,
      Key: key,
      Body: Readable.from(withinLimit(head, rest, maxFileBytes, counted)),
      ContentType: contentType,
    },
  });
  await upload.done();
  return { contentType, bytes: counted.bytes, width: null, height: null };
}
