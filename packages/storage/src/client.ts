import type { Readable } from "node:stream";

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";

import type { StorageEnv } from "./env";

export interface Storage {
  client: S3Client;
  bucket: string;
}

export function createStorage(env: StorageEnv): Storage {
  return {
    bucket: env.S3_BUCKET,
    client: new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      // As for the database: a server that never answers fails within seconds; one that takes
      // the request, then says nothing, within 30 s an attempt. Until the answer starts only: a
      // download that its client pauses goes on.
      requestHandler: {
        connectionTimeout: 5000,
        requestTimeout: 30_000,
        throwOnRequestTimeout: true,
      },
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    }),
  };
}

function isNotFound(error: unknown) {
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
}

/** Creates the bucket if needed; the API calls it at startup, as it applies the migrations. */
export async function ensureBucket({ client, bucket }: Storage) {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

/** Fails when the bucket cannot be reached: for health checks. */
export async function pingStorage({ client, bucket }: Storage) {
  await client.send(new HeadBucketCommand({ Bucket: bucket }));
}

/** The content of a stored file, or undefined when there is no such key. */
export async function openFile({ client, bucket }: Storage, key: string) {
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return object.Body as Readable;
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

export async function deleteFile({ client, bucket }: Storage, key: string) {
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}
