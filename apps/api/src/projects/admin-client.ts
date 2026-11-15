import { createHash } from "node:crypto";
import type { LookupFunction } from "node:net";

import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  type ExceptionFilter,
  Inject,
  Injectable,
  NotFoundException,
  type OnApplicationShutdown,
} from "@nestjs/common";
import {
  type AdminApp,
  adminAppSchema,
  type AdminFeature,
  type AdminMeta,
  adminMetaSchema,
  adminRunsSchema,
  adminWorkflowsSchema,
  type EnvironmentProblem,
} from "@repo/schemas";
import { type Dispatcher, errors, fetch, type Response } from "undici";
import type { z } from "zod";

import { type ApiEnv, ENV } from "#src/env";
import { environmentAgent, LOOKUP, RefusedAddress } from "#src/projects/addresses";
import { type OpenApiDocument, openApiDocumentSchema } from "#src/projects/routes";

/** Long enough for a server far away, short enough for a page that waits on it. */
export const ADMIN_TIMEOUT_MS = 5000;

/** How long the platform trusts what an environment said of its revision: a deploy may change it. */
export const META_TTL_MS = 60_000;

/**
 * The most the platform reads of one answer, decompressed: far above a run of 2000 steps, far
 * below what would hold the memory and the event loop of the platform. A bigger one is cancelled.
 */
export const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

/** The most the description of an app takes: names and paths, far below this. */
export const MAX_APP_BYTES = 1024 * 1024;

/** The most of an OpenAPI document the platform reads: the routes of an app, with their schemas. */
export const MAX_OPENAPI_BYTES = 4 * 1024 * 1024;

/** What the platform repeats of what an environment says: a message to show, not a document. */
const MAX_ECHO = 300;

/** A workflow no project has, as a slug starts with a letter: an empty page of runs. */
const NO_WORKFLOW = "-";

/** What a project of revision 0 is, which has no `meta`: version 1 and nothing added. */
function revisionZero(): AdminMeta {
  return {
    api: "admin",
    version: 1,
    revision: 0,
    features: [],
    limits: { runs: 100, steps: 2000 },
    now: null,
  };
}

/** Why the platform could not read an environment: it answers 502, with the problem. */
export class EnvironmentError extends Error {
  constructor(
    readonly problem: EnvironmentProblem,
    message: string,
  ) {
    super(message);
    this.name = "EnvironmentError";
  }
}

/** An environment is not the platform: what fails there is a 502, with what failed. */
@Catch(EnvironmentError)
export class EnvironmentErrorFilter implements ExceptionFilter {
  catch(error: EnvironmentError, host: ArgumentsHost) {
    // The response of Express, typed by what is used of it: its types are not a dependency.
    const response = host
      .switchToHttp()
      .getResponse<{ err?: unknown; status(code: number): { json(body: unknown): void } }>();
    // pino-http logs this error with the 502, instead of one of its own that says nothing of the
    // environment. Its message is the one the caller gets, which never holds the key.
    response.err = error;
    response.status(502).json({ statusCode: 502, problem: error.problem, message: error.message });
  }
}

export interface AdminTarget {
  /** The address of the API, without /admin/v1. */
  url: string;
  key: string;
  /**
   * An address of Dev, which the tool gave itself on the machine of its executor: reached
   * whatever ENVIRONMENT_ADDRESSES says of this machine, never the addresses always refused.
   */
  dev?: boolean;
}

/** What an answer other than 2xx means, for a call. */
export interface Reading {
  /** A 404: the admin API is closed (`closed`), or the run or step asked for is not there. */
  on404?: "closed" | "resource";
  /** A 400: the platform's own request was refused (`fail`), or the caller's, sent back (`relay`). */
  on400?: "fail" | "relay";
}

/** At most `MAX_ECHO` characters of `text`. */
function echo(text: string) {
  return text.length > MAX_ECHO ? `${text.slice(0, MAX_ECHO)}…` : text;
}

/** Where a redirect leads: its address and path, as its query or fragment may carry anything. */
function destinationOf(location: string | null, from: URL) {
  if (location === null) {
    return "no address";
  }
  try {
    const { origin, pathname } = new URL(location, from);
    return echo(`${origin}${pathname}`);
  } catch {
    return "an address that is none";
  }
}

/**
 * The problem of an answer whose status is not 2xx, the same on every route; `from` is what was
 * asked, against which a redirect is read.
 */
export function problemOf(status: number, location: string | null, from: URL) {
  if (status === 401) {
    return new EnvironmentError("refused", "The admin API refuses this key");
  }
  if (status === 404) {
    return new EnvironmentError("closed", "The admin API is closed: no ADMIN_API_KEY in its .env");
  }
  if (status >= 300 && status < 400) {
    return new EnvironmentError(
      "failed",
      `The admin API answered ${status}, a redirect to ${destinationOf(location, from)}: the platform does not follow it, give the address it redirects to`,
    );
  }
  return new EnvironmentError("failed", `The admin API answered ${status}`);
}

function isTimeout(error: unknown) {
  return error instanceof DOMException && error.name === "TimeoutError";
}

/**
 * What fetch says of a failed connection: the code of the system error under it (ECONNREFUSED,
 * ENOTFOUND…). Never the message of the error itself, which may quote the request, key included.
 */
function causeOf(error: unknown) {
  const cause = (error as { cause?: { code?: unknown; message?: unknown } }).cause;
  if (typeof cause?.code === "string") {
    return cause.code;
  }
  return typeof cause?.message === "string" ? echo(cause.message) : "no reason given";
}

/**
 * A body that stopped coming: the time ran out, or the connection was lost (undici's SocketError,
 * a system error such as ECONNRESET). A body that does not decompress is neither.
 */
function lost(error: unknown) {
  const cause = (error as { cause?: unknown }).cause;
  return (
    isTimeout(error) ||
    cause instanceof errors.SocketError ||
    typeof (cause as { syscall?: unknown } | undefined)?.syscall === "string"
  );
}

function unreachable(target: AdminTarget, error: unknown) {
  return new EnvironmentError(
    "unreachable",
    isTimeout(error)
      ? `${target.url} did not answer within ${ADMIN_TIMEOUT_MS / 1000} s`
      : `${target.url} cannot be reached: ${causeOf(error)}`,
  );
}

/** An address the platform does not connect to: where the address of the environment led, and why. */
function blocked(target: AdminTarget, { address, reason }: RefusedAddress) {
  return new EnvironmentError(
    "blocked",
    `${target.url} leads to ${address}, an address the platform does not connect to: ${reason}`,
  );
}

async function call(dispatcher: Dispatcher, target: AdminTarget, url: URL) {
  try {
    return await fetch(url, {
      dispatcher,
      // No key: the page of a web app, which is asked for nothing else.
      headers:
        target.key === ""
          ? { accept: "text/html, */*" }
          : { authorization: `Bearer ${target.key}`, accept: "application/json" },
      // It covers the body too: an answer that stalls halfway is an environment that does not answer.
      signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS),
      // A redirect could carry the key to another host: it is not followed, but said.
      redirect: "manual",
    });
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof RefusedAddress) {
      throw blocked(target, cause);
    }
    if (isTimeout(error) || cause !== undefined) {
      throw unreachable(target, error);
    }
    // No connection was tried: the request itself could not be made, a key unfit for a header.
    throw new EnvironmentError(
      "failed",
      "The platform could not make the request: give the key of this environment again",
    );
  }
}

/** Lets go of an answer that is not read: its connection is closed, not held until collected. */
async function discard(response: Response) {
  await response.body?.cancel().catch(() => {});
}

/**
 * An answer larger than the platform reads: a failure of the API, or for a route whose answer is
 * small by its nature (`app`), an answer that does not follow the admin API.
 */
function tooLarge(maxBytes: number) {
  return new EnvironmentError(
    maxBytes === MAX_ANSWER_BYTES ? "failed" : "incompatible",
    `The answer is larger than ${maxBytes / 1024 / 1024} MB: the platform reads no more of it`,
  );
}

/** The body of the answer to `path` as text, decompressed, up to `maxBytes`. */
async function textOf(
  target: AdminTarget,
  path: string,
  response: Response,
  maxBytes = MAX_ANSWER_BYTES,
) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await discard(response);
    throw tooLarge(maxBytes);
  }
  if (response.body === null) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read().catch((error: unknown) => {
      if (lost(error)) {
        throw unreachable(target, error);
      }
      // An answer that came and cannot be read: a body that does not decompress (Z_DATA_ERROR…).
      throw new EnvironmentError(
        "failed",
        `The answer of ${path} cannot be read: ${causeOf(error)}`,
      );
    });
    if (chunk.done) {
      return Buffer.concat(chunks).toString("utf8");
    }
    // Counted as it comes out of the decompression: a small body may inflate to gigabytes.
    size += chunk.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge(maxBytes);
    }
    chunks.push(chunk.value);
  }
}

/** JSON, or undefined for what is not. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Why a project refused a request, from the `message` of its answer. */
function reasonOf(body: unknown) {
  const message = (body as { message?: unknown } | null | undefined)?.message;
  if (message === undefined) {
    return "no reason given";
  }
  return typeof message === "string" ? message : JSON.stringify(message);
}

/** The calls of the platform to the admin API of an environment, version 1. */
@Injectable()
export class AdminClient implements OnApplicationShutdown {
  private readonly metas = new Map<string, { meta: AdminMeta; until: number }>();
  /** The descriptions of the apps, by address and key, with when they were read. */
  private readonly apps = new Map<string, { app: AdminApp; at: number }>();
  /** The calls under way: another caller asking the same thing meanwhile gets the same answer. */
  private readonly inflight = new Map<string, Promise<unknown>>();
  /** Its connections, kept alive between calls, to the addresses ENVIRONMENT_ADDRESSES allows. */
  private readonly agent: Dispatcher;
  /** Those to the applications of Dev, on the machine of the executor. */
  private readonly devAgent: Dispatcher;

  constructor(@Inject(ENV) env: ApiEnv, @Inject(LOOKUP) lookup: LookupFunction) {
    this.agent = environmentAgent(env.ENVIRONMENT_ADDRESSES, lookup);
    this.devAgent = environmentAgent("any", lookup);
  }

  /** Once the server no longer takes requests: the calls under way end, then their connections. */
  async onApplicationShutdown() {
    await Promise.all([this.agent.close(), this.devAgent.close()]);
  }

  private dispatcher(target: AdminTarget) {
    return target.dev ? this.devAgent : this.agent;
  }

  /**
   * The revision of the environment and what it adds. A project of revision 0 answers 404 to
   * `meta`, as an admin API that is closed does to everything: an empty page of runs tells them
   * apart.
   */
  async meta(target: AdminTarget, { fresh = false }: { fresh?: boolean } = {}): Promise<AdminMeta> {
    const id = idOf(target);
    const known = this.metas.get(id);
    // `fresh`: asked again, as a test of the address does, whatever was said a minute ago.
    if (!fresh && known && known.until > Date.now()) {
      return known.meta;
    }
    return this.shared(`${id} meta`, async () => {
      let meta: AdminMeta;
      try {
        meta = await this.get(target, "meta", adminMetaSchema);
      } catch (error) {
        if (!(error instanceof EnvironmentError) || error.problem !== "closed") {
          throw error;
        }
        await this.get(target, "runs", adminRunsSchema, {
          query: { workflow: NO_WORKFLOW, limit: "1" },
        });
        meta = revisionZero();
      }
      this.remember(id, meta);
      return meta;
    });
  }

  /**
   * Whether a web app answers at `url`: the status of its page, without a key, read no further.
   * The same agent as the admin APIs: the same addresses refused, the same 5 s.
   */
  async probe(url: string) {
    const response = await call(this.agent, { url, key: "" }, new URL(url));
    await discard(response);
    return { status: response.status };
  }

  /**
   * The OpenAPI document an API serves at /docs-json, which documents its routes: public, asked
   * without a key, through the same agent (the same addresses refused, the same 5 s). An API that
   * serves none answers 404: its project was generated before, `outdated`.
   */
  async openApi(url: string): Promise<OpenApiDocument> {
    const target = { url, key: "" };
    const address = new URL(`${url}/docs-json`);
    return this.shared(`${url} docs-json`, async () => {
      const response = await call(this.dispatcher(target), target, address);
      if (response.status === 404) {
        await discard(response);
        throw new EnvironmentError(
          "outdated",
          `${url} serves no /docs-json: regenerate the project, its API documents its routes there`,
        );
      }
      if (!response.ok) {
        await discard(response);
        throw problemOf(response.status, response.headers.get("location"), address);
      }
      const text = await textOf(target, "docs-json", response, MAX_OPENAPI_BYTES);
      const parsed = openApiDocumentSchema.safeParse(parse(text));
      if (!parsed.success) {
        throw new EnvironmentError(
          "incompatible",
          `What ${url} serves at /docs-json is no OpenAPI document`,
        );
      }
      return parsed.data;
    });
  }

  /** What an environment said of its revision lately, without asking it: none once forgotten. */
  known(target: AdminTarget): AdminMeta | undefined {
    const known = this.metas.get(idOf(target));
    return known && known.until > Date.now() ? known.meta : undefined;
  }

  /**
   * What the app says it is and does (revision 2), kept a minute as its meta is: its code changes
   * when it is deployed only. With when it was read.
   */
  async app(target: AdminTarget): Promise<{ app: AdminApp; at: Date }> {
    const id = idOf(target);
    const known = this.apps.get(id);
    if (known && known.at + META_TTL_MS > Date.now()) {
      return { app: known.app, at: new Date(known.at) };
    }
    const app = await this.get(target, "app", adminAppSchema, { maxBytes: MAX_APP_BYTES });
    const at = Date.now();
    for (const [other, entry] of this.apps) {
      if (entry.at + META_TTL_MS <= at) {
        this.apps.delete(other);
      }
    }
    this.apps.set(id, { app, at });
    return { app, at: new Date(at) };
  }

  /** Forgets what the environments said of their revision: the next call asks again. */
  forget() {
    this.metas.clear();
    this.apps.clear();
    this.inflight.clear();
  }

  /** The meta of the environment if it serves `feature`; an EnvironmentError `outdated` otherwise. */
  async require(target: AdminTarget, feature: AdminFeature) {
    const meta = await this.meta(target);
    if (!meta.features.includes(feature)) {
      throw new EnvironmentError(
        "outdated",
        `The project serves revision ${meta.revision} of the admin API, without ${feature}: regenerate it`,
      );
    }
    return meta;
  }

  /**
   * Its workflows, with its meta: from revision 1, the active runs only, as the full count reads
   * every run. The state of the environment and its overview both ask this, at the same time.
   */
  async workflows(target: AdminTarget) {
    const meta = await this.meta(target);
    const active = meta.features.includes("workflows.counts");
    const { workflows } = await this.get(target, "workflows", adminWorkflowsSchema, {
      query: active ? { counts: "active" } : {},
    });
    return { meta, active, workflows };
  }

  /** GETs `path` under /admin/v1, and gives the answer once `schema` reads it. */
  async get<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    schema: Schema,
    {
      query = {},
      on404 = "closed",
      on400 = "fail",
      maxBytes = MAX_ANSWER_BYTES,
    }: { query?: Record<string, string>; maxBytes?: number } & Reading = {},
  ): Promise<z.output<Schema>> {
    const url = new URL(`${target.url}/admin/v1/${path}`);
    for (const [name, value] of Object.entries(query)) {
      url.searchParams.set(name, value);
    }
    // The parsed answer is shared, never the response, whose body is read once.
    return this.shared(`${idOf(target)} ${url.href} ${on404} ${on400}`, () =>
      this.read(target, url, path, schema, { on404, on400 }, maxBytes),
    );
  }

  private async read<Schema extends z.ZodType>(
    target: AdminTarget,
    url: URL,
    path: string,
    schema: Schema,
    { on404, on400 }: Required<Reading>,
    maxBytes: number,
  ): Promise<z.output<Schema>> {
    const response = await call(this.dispatcher(target), target, url);
    if (response.status === 404 && on404 === "resource") {
      await discard(response);
      // A closed admin API answers 404 to everything: its meta, kept a minute, tells them apart.
      await this.meta(target);
      throw new NotFoundException(`Nothing at ${path} in this environment`);
    }
    if (response.status === 400 && on400 === "relay") {
      // The platform checks what it sends: a project that refuses it does not know it yet.
      const reason = reasonOf(parse(await textOf(target, path, response)));
      throw new BadRequestException(`The admin API refuses this request: ${echo(reason)}`);
    }
    if (!response.ok) {
      await discard(response);
      throw problemOf(response.status, response.headers.get("location"), url);
    }
    const parsed = schema.safeParse(parse(await textOf(target, path, response, maxBytes)));
    if (!parsed.success) {
      throw new EnvironmentError(
        "incompatible",
        `The answer of ${path} does not follow version 1 of the admin API`,
      );
    }
    return parsed.data;
  }

  private shared<T>(id: string, run: () => Promise<T>): Promise<T> {
    const pending = this.inflight.get(id);
    if (pending) {
      return pending as Promise<T>;
    }
    const started: Promise<T> = run().finally(() => {
      // Unless forgotten meanwhile, and asked again.
      if (this.inflight.get(id) === started) {
        this.inflight.delete(id);
      }
    });
    this.inflight.set(id, started);
    return started;
  }

  /** Keeps a meta for META_TTL_MS, and forgets those past theirs: removed environments, old keys. */
  private remember(id: string, meta: AdminMeta) {
    const now = Date.now();
    for (const [known, entry] of this.metas) {
      if (entry.until <= now) {
        this.metas.delete(known);
      }
    }
    this.metas.set(id, { meta, until: now + META_TTL_MS });
  }
}

/** An environment as the caches know it. The key is part of it: another key may reach another project behind a proxy. */
function idOf(target: AdminTarget) {
  return `${target.url} ${createHash("sha256").update(target.key).digest("hex")}`;
}
