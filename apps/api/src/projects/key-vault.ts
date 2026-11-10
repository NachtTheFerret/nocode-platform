import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import { type ApiEnv, ENV } from "#src/env";

const ALGORITHM = "aes-256-gcm";
/** The form of a sealed key, so that another one can follow. */
const VERSION = "v1";

/**
 * Seals the admin keys of the environments with ENVIRONMENT_KEYS_SECRET: a copy of the database,
 * a backup, holds no key in clear. Each seal has its own nonce, and its tag refuses a sealed key
 * that was changed, or sealed with another secret.
 */
@Injectable()
export class KeyVault {
  private readonly secret: Buffer | undefined;

  constructor(@Inject(ENV) env: ApiEnv) {
    this.secret =
      env.ENVIRONMENT_KEYS_SECRET === undefined
        ? undefined
        : Buffer.from(env.ENVIRONMENT_KEYS_SECRET, "hex");
  }

  private key() {
    if (this.secret === undefined) {
      throw new Error("ENVIRONMENT_KEYS_SECRET is not set: run pnpm bootstrap");
    }
    return this.secret;
  }

  seal(key: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, this.key(), nonce);
    const sealed = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
    return [VERSION, nonce, cipher.getAuthTag(), sealed]
      .map((part) => (typeof part === "string" ? part : part.toString("base64")))
      .join(".");
  }

  open(sealed: string) {
    const [version, nonce, tag, data] = sealed.split(".");
    if (version !== VERSION || !nonce || !tag || !data) {
      throw new Error("Not a key this platform sealed");
    }
    const decipher = createDecipheriv(ALGORITHM, this.key(), Buffer.from(nonce, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString(
      "utf8",
    );
  }
}
