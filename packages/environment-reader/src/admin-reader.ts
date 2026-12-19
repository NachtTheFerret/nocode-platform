import {
  type AdminApp,
  adminAppSchema,
  adminInstancesSchema,
  type AdminFeature,
  type AdminMeta,
  adminMetaSchema,
  adminRunsSchema,
  adminWorkflowsSchema,
  servesFeature,
} from "@repo/schemas";
import type { z } from "zod";

import { EnvironmentError, RelayRefusal } from "./errors";
import { type OpenApiDocument, openApiDocumentSchema } from "./routes";

/** Long enough for a server far away, short enough for a page that waits on it. */
export const ADMIN_TIMEOUT_MS = 5000;

/**
 * The time of a write of the test mode: a route of the app called from the console has 30 s in the
 * project, and resetting the database writes its test data again.
 */
export const TEST_TIMEOUT_MS = 35_000;

/** How long the platform trusts what an environment said of its revision: a deploy may change it. */
export const META_TTL_MS = 60_000;

/**
 * The most the platform reads of one answer, decompressed: far above a run of 2000 steps, far
 * below what would hold the memory and the event loop of the platform. A bigger one is cancelled.
 */
export const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

/** The most the description of an app takes: names and paths, far below this. */
export const MAX_APP_BYTES = 1024 * 1024;
/** The processes of a project, each with a description: a few apps of a few instances. */
export const MAX_INSTANCES_BYTES = 16 * MAX_APP_BYTES;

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

/** What the reader reads of an answer: the standard Response has it, undici's too. */
export interface Answer {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  readonly body: {
    getReader(): {
      read(): Promise<{ done: false; value: Uint8Array } | { done: true; value?: unknown }>;
      cancel(): Promise<void>;
    };
    cancel(): Promise<void>;
  } | null;
}

/**
 * A write the reader sends: its method, and its body in JSON; with the time it has, for one that
 * takes longer than a read (a route of the app called by the test mode).
 */
export interface Sent {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  body: string;
  timeoutMs?: number;
}

/** A call of the test mode: its method, what it sends, how its answer reads, the time it has. */
export interface TestCall<Schema extends z.ZodType> {
  method?: "GET" | "POST" | "PUT";
  /** Sent as JSON; `{}` for a write that takes nothing. */
  body?: unknown;
  query?: Record<string, string>;
  /** None: a route that answers 204, of which nothing is read. */
  schema?: Schema;
  timeoutMs?: number;
}

/**
 * How the reader calls an environment: GETs `url`, or sends `sent` to it, as `requestOf` says,
 * and gives the answer whatever its status. A call that fails is an EnvironmentError
 * (`connectionError`).
 */
export type Transport = (target: AdminTarget, url: URL, sent?: Sent) => Promise<Answer>;

export interface AdminReaderOptions {
  transport: Transport;
  /**
   * Whether a body that stopped coming lost its connection, as the transport tells it (a system
   * error under it…): an environment that no longer answers. A time run out always is.
   */
  lost?: (error: unknown) => boolean;
  /** The time the transport gives a call, body included: said when it runs out. */
  timeoutMs?: number;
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

/** Whether the time of a call ran out. */
export function isTimeout(error: unknown) {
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

function unreachable(target: AdminTarget, error: unknown, timeoutMs: number) {
  return new EnvironmentError(
    "unreachable",
    isTimeout(error)
      ? `${target.url} did not answer within ${timeoutMs / 1000} s`
      : `${target.url} cannot be reached: ${causeOf(error)}`,
  );
}

/**
 * How a transport asks `target`: its key, the time it has, body included (an answer that stalls
 * halfway is an environment that does not answer), and no redirect followed, which could carry the
 * key to another host. A write (`sent`) carries its method and its JSON, and the time it has when
 * it says one.
 */
export function requestOf(target: AdminTarget, timeoutMs = ADMIN_TIMEOUT_MS, sent?: Sent) {
  return {
    method: sent?.method ?? "GET",
    // No key: the page of a web app, which is asked for nothing else.
    headers:
      target.key === ""
        ? { accept: "text/html, */*" }
        : {
            authorization: `Bearer ${target.key}`,
            accept: "application/json",
            ...(sent ? { "content-type": "application/json" } : {}),
          },
    ...(sent ? { body: sent.body } : {}),
    signal: AbortSignal.timeout(sent?.timeoutMs ?? timeoutMs),
    redirect: "manual" as const,
  };
}

/** The error of a call to `target` that fetch rejected: the time ran out, or no connection. */
export function connectionError(target: AdminTarget, error: unknown, timeoutMs = ADMIN_TIMEOUT_MS) {
  if (isTimeout(error) || (error as { cause?: unknown }).cause !== undefined) {
    return unreachable(target, error, timeoutMs);
  }
  // No connection was tried: the request itself could not be made, a key unfit for a header.
  return new EnvironmentError(
    "failed",
    "The platform could not make the request: give the key of this environment again",
  );
}

/** Lets go of an answer that is not read: its connection is closed, not held until collected. */
async function discard(response: Answer) {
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

/**
 * A digest of a key, to tell keys apart in the caches without keeping them there. Not a
 * cryptographic one (cyrb53): a cache key, the same in the browser as in Node.
 */
function digestOf(text: string) {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  first ^= Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507);
  second ^= Math.imul(first ^ (first >>> 13), 3266489909);
  return (4294967296 * (2097151 & second) + (first >>> 0)).toString(36);
}

/** An environment as the caches know it. The key is part of it: another key may reach another project behind a proxy. */
function idOf(target: AdminTarget) {
  return `${target.url} ${digestOf(target.key)}`;
}

/** The calls of the platform to the admin API of an environment, version 1, through a transport. */
export class AdminReader {
  private readonly metas = new Map<string, { meta: AdminMeta; until: number }>();
  /** The descriptions of the apps, by address and key, with when they were read. */
  private readonly apps = new Map<string, { app: AdminApp; at: number }>();
  /** The calls under way: another caller asking the same thing meanwhile gets the same answer. */
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly transport: Transport;
  private readonly lost: (error: unknown) => boolean;
  private readonly timeoutMs: number;

  constructor({ transport, lost = () => false, timeoutMs = ADMIN_TIMEOUT_MS }: AdminReaderOptions) {
    this.transport = transport;
    this.lost = lost;
    this.timeoutMs = timeoutMs;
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
   * The same transport as the admin APIs: the same addresses refused, the same 5 s.
   */
  async probe(url: string) {
    const response = await this.transport({ url, key: "" }, new URL(url));
    await discard(response);
    return { status: response.status };
  }

  /**
   * The OpenAPI document an API serves at /docs-json, which documents its routes: public, asked
   * without a key, through the same transport (the same addresses refused, the same 5 s). An API
   * that serves none answers 404: its project was generated before, `outdated`. An API of Dev
   * (`dev`) is reached as its admin API is, on the machine of the executor.
   */
  async openApi(
    url: string,
    { dev = false }: { dev?: boolean | undefined } = {},
  ): Promise<OpenApiDocument> {
    const target: AdminTarget = { url, key: "", ...(dev ? { dev: true } : {}) };
    const address = new URL(`${url}/docs-json`);
    return this.shared(`${url} ${dev ? "dev" : "env"} docs-json`, async () => {
      const response = await this.transport(target, address);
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
      const text = await this.text(target, "docs-json", response, MAX_OPENAPI_BYTES);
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

  /**
   * The processes of every app of the project (revision 12), with the description of each one's
   * code: up to several, each as big as an app's description.
   */
  async instances(target: AdminTarget) {
    return this.get(target, "instances", adminInstancesSchema, { maxBytes: MAX_INSTANCES_BYTES });
  }

  /** The meta of the environment if it serves `feature`; an EnvironmentError `outdated` otherwise. */
  async require(target: AdminTarget, feature: AdminFeature) {
    const meta = await this.meta(target);
    if (!servesFeature(meta, feature)) {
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

  /**
   * GETs `path` under /admin/v1, and gives the answer once `schema` reads it. Nothing there
   * (`on404: "resource"`) or a request refused (`on400: "relay"`) is a RelayRefusal.
   */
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

  /**
   * Sends a write to `path` under /admin/v1 (revision 6, the rows of a table), and gives the
   * answer once `schema` reads it. Sent once and shared with no one: a write that did not answer
   * may have been made, and sent again it could be made twice. A table or a row not there is a
   * 404, values the project refuses a 400, writing closed in the environment a 403.
   */
  async send<Schema extends z.ZodType>(
    target: AdminTarget,
    method: Sent["method"],
    path: string,
    body: unknown,
    schema: Schema,
  ): Promise<z.output<Schema>> {
    const url = new URL(`${target.url}/admin/v1/${path}`);
    return this.read(
      target,
      url,
      path,
      schema,
      { on404: "resource", on400: "relay" },
      MAX_ANSWER_BYTES,
      { method, body: JSON.stringify(body) },
    );
  }

  /**
   * Calls a route of the test mode (revision 5, `test/<path>` under /admin/v1) of one app, and
   * gives its answer once `schema` reads it; nothing for a route that answers 204. Only where its
   * meta says the test mode is open: a meta kept from before a deploy is asked again first. A
   * write is sent once, with `timeoutMs`; what the project refuses, a 400, a 404 (an event or a
   * workflow it does not know, a run of another app) or a 409 (a run not stopped), is relayed with
   * what it says.
   */
  async test<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    { method = "GET", body, query = {}, schema, timeoutMs = this.timeoutMs }: TestCall<Schema> = {},
  ): Promise<z.output<Schema>> {
    let meta = await this.require(target, "test");
    if (meta.test !== true) {
      meta = await this.meta(target, { fresh: true });
    }
    if (meta.test !== true) {
      throw new RelayRefusal(
        409,
        "The test mode is not open in this environment: a project opens it in development, or with ADMIN_TEST_MODE=on (Dev, once deployed again)",
      );
    }
    const url = new URL(`${target.url}/admin/v1/test/${path}`);
    for (const [name, value] of Object.entries(query)) {
      url.searchParams.set(name, value);
    }
    const sent: Sent | undefined =
      method === "GET" ? undefined : { method, body: JSON.stringify(body ?? {}), timeoutMs };
    const response = await this.transport(target, url, sent);
    if (response.status === 400 || response.status === 404 || response.status === 409) {
      const reason = reasonOf(parse(await this.text(target, path, response)));
      throw new RelayRefusal(response.status, echo(reason));
    }
    if (!response.ok) {
      await discard(response);
      throw problemOf(response.status, response.headers.get("location"), url);
    }
    const text = await this.text(target, path, response, MAX_ANSWER_BYTES, timeoutMs);
    if (!schema) {
      return undefined as z.output<Schema>;
    }
    const parsed = schema.safeParse(parse(text));
    if (!parsed.success) {
      throw new EnvironmentError(
        "incompatible",
        `The answer of test/${path} does not follow version 1 of the admin API`,
      );
    }
    return parsed.data;
  }

  /**
   * Sends an action of the operator (revision 10, ADR 0028) to `path` under /admin/v1, and gives
   * its answer once `schema` reads it. Sent once and shared with no one: an action that did not
   * answer may have been made. What the project refuses is relayed with what it says: a 400, a 404
   * (a run or a workflow of another app) or a 409 (a run the action does not apply to).
   */
  async act<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    { method = "POST", body, schema }: { method?: "POST" | "PUT"; body?: unknown; schema: Schema },
  ): Promise<z.output<Schema>> {
    await this.require(target, "actions");
    const url = new URL(`${target.url}/admin/v1/${path}`);
    const response = await this.transport(target, url, {
      method,
      body: JSON.stringify(body ?? {}),
    });
    if (response.status === 400 || response.status === 404 || response.status === 409) {
      const reason = reasonOf(parse(await this.text(target, path, response)));
      throw new RelayRefusal(response.status, echo(reason));
    }
    if (!response.ok) {
      await discard(response);
      throw problemOf(response.status, response.headers.get("location"), url);
    }
    const parsed = schema.safeParse(parse(await this.text(target, path, response)));
    if (!parsed.success) {
      throw new EnvironmentError(
        "incompatible",
        `The answer of ${path} does not follow version 1 of the admin API`,
      );
    }
    return parsed.data;
  }

  private async read<Schema extends z.ZodType>(
    target: AdminTarget,
    url: URL,
    path: string,
    schema: Schema,
    { on404, on400 }: Required<Reading>,
    maxBytes: number,
    sent?: Sent,
  ): Promise<z.output<Schema>> {
    const response = await this.transport(target, url, sent);
    if (response.status === 403 && sent) {
      // Its key opens the admin API, which does not write the rows here: ADMIN_DATA_WRITES.
      const reason = reasonOf(parse(await this.text(target, path, response)));
      throw new RelayRefusal(
        403,
        `The admin API does not write the data in this environment: ${echo(reason)}`,
      );
    }
    if (response.status === 404 && on404 === "resource") {
      await discard(response);
      // A closed admin API answers 404 to everything: its meta, kept a minute, tells them apart.
      await this.meta(target);
      throw new RelayRefusal(404, `Nothing at ${path} in this environment`);
    }
    if (response.status === 400 && on400 === "relay") {
      // The platform checks what it sends: a project that refuses it does not know it yet.
      const reason = reasonOf(parse(await this.text(target, path, response)));
      throw new RelayRefusal(400, `The admin API refuses this request: ${echo(reason)}`);
    }
    if (!response.ok) {
      await discard(response);
      throw problemOf(response.status, response.headers.get("location"), url);
    }
    const parsed = schema.safeParse(parse(await this.text(target, path, response, maxBytes)));
    if (!parsed.success) {
      throw new EnvironmentError(
        "incompatible",
        `The answer of ${path} does not follow version 1 of the admin API`,
      );
    }
    return parsed.data;
  }

  /**
   * The body of the answer to `path` as text, decompressed, up to `maxBytes`; `timeoutMs` is the
   * time the call had, said when it ran out.
   */
  private async text(
    target: AdminTarget,
    path: string,
    response: Answer,
    maxBytes = MAX_ANSWER_BYTES,
    timeoutMs = this.timeoutMs,
  ) {
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await discard(response);
      throw tooLarge(maxBytes);
    }
    if (response.body === null) {
      return "";
    }
    const reader = response.body.getReader();
    // A byte order mark is kept, as text: JSON does not start with one.
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let text = "";
    let size = 0;
    for (;;) {
      const chunk = await reader.read().catch((error: unknown) => {
        // A body that stopped coming: the time ran out, or the connection was lost.
        if (isTimeout(error) || this.lost(error)) {
          throw unreachable(target, error, timeoutMs);
        }
        // An answer that came and cannot be read: a body that does not decompress (Z_DATA_ERROR…).
        throw new EnvironmentError(
          "failed",
          `The answer of ${path} cannot be read: ${causeOf(error)}`,
        );
      });
      if (chunk.done) {
        return text + decoder.decode();
      }
      // Counted as it comes out of the decompression: a small body may inflate to gigabytes.
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge(maxBytes);
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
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
