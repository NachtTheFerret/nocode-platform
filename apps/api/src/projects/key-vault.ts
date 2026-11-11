import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import { type ApiEnv, ENV } from "#src/env";

const ALGORITHM = "aes-256-gcm";
/**
 * The form of a sealed key. v1, the first one, seals the key alone; v2 binds it to the
 * deployment it was sealed for. v1 is still opened, and sealed again in v2 at its first use.
 */
const VERSION = "v2";
const VERSION_1 = "v1";

/**
 * What a sealed key is bound to: it opens for this deployment (an application in an environment),
 * at this address, only. A deployment the migration made from an environment kept the id of the
 * environment, which its key was sealed for.
 */
export interface Binding {
  deploymentId: string;
  url: string;
}

/**
 * Seals the admin keys of the deployed APIs with ENVIRONMENT_KEYS_SECRET: a copy of the database,
 * a backup, holds no key in clear. Each seal has its own nonce, and its tag refuses a sealed key
 * that was changed, sealed with another secret, or moved: the deployment and its address are
 * authenticated with it, so that someone who can write the table but lacks the secret cannot send
 * a key to an address of theirs, by changing the address or by copying the key to another row.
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

  seal(key: string, binding: Binding) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, this.key(), nonce);
    cipher.setAAD(additionalData(binding));
    const sealed = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
    return [VERSION, nonce, cipher.getAuthTag(), sealed]
      .map((part) => (typeof part === "string" ? part : part.toString("base64")))
      .join(".");
  }

  open(sealed: string, binding: Binding) {
    const [version, nonce, tag, data] = sealed.split(".");
    if ((version !== VERSION && version !== VERSION_1) || !nonce || !tag || !data) {
      throw new Error("Not a key this platform sealed");
    }
    const decipher = createDecipheriv(ALGORITHM, this.key(), Buffer.from(nonce, "base64"));
    if (version === VERSION) {
      decipher.setAAD(additionalData(binding));
    }
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    try {
      return Buffer.concat([
        decipher.update(Buffer.from(data, "base64")),
        decipher.final(),
      ]).toString("utf8");
    } catch (error) {
      throw new Error(
        `The key of deployment ${binding.deploymentId} does not open for ${binding.url}: changed or moved outside the platform, or sealed with another ENVIRONMENT_KEYS_SECRET`,
        { cause: error },
      );
    }
  }

  /** Sealed in an older form: to seal again, now that it was opened. */
  outdated(sealed: string) {
    return !sealed.startsWith(`${VERSION}.`);
  }
}

/** An id is a uuid and an address holds no line break: the two cannot run into each other. */
function additionalData({ deploymentId, url }: Binding) {
  return Buffer.from(`${deploymentId}\n${url}`, "utf8");
}
