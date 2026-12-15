import type { LookupFunction } from "node:net";

import { Inject, Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { FAILED_DEPENDENCY, type RepositoryHost } from "@repo/schemas";
import { type Dispatcher, fetch } from "undici";

import { type ApiEnv, ENV } from "#src/env";
import { environmentAgent, LOOKUP, RefusedAddress } from "#src/projects/addresses";
import { ExecutorError } from "#src/projects/executor-client";

/** The longest a host takes to say what it is: it answered a clone or a push moments before. */
export const HOST_TIMEOUT_MS = 10_000;

/** The most of an answer read: a version is a few bytes, and a page is not an answer. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** What a GET to a host answered: its status, its headers, and its body when it was small. */
export interface HostAnswer {
  status: number;
  headers: Headers;
  /** Null for a body over 64 KiB, which no version route gives. */
  text: string | null;
}

/**
 * The calls of the platform to the host of a remote (ADR 0029): what it is, and its requests, to
 * the addresses ENVIRONMENT_ADDRESSES allows, as the calls to environments are. A redirect is
 * never followed: where it leads is not the host the token is for.
 */
@Injectable()
export class HostClient implements OnApplicationShutdown {
  private readonly agent: Dispatcher;

  constructor(@Inject(ENV) env: ApiEnv, @Inject(LOOKUP) lookup: LookupFunction) {
    this.agent = environmentAgent(env.ENVIRONMENT_ADDRESSES, lookup);
  }

  async onApplicationShutdown() {
    await this.agent.close();
  }

  get(url: URL, headers: Record<string, string>): Promise<HostAnswer> {
    return this.send("GET", url, headers);
  }

  /** A call with its method and JSON body; its answer read up to `maxBytes`, null beyond. */
  async send(
    method: string,
    url: URL,
    headers: Record<string, string>,
    body?: unknown,
    maxBytes = MAX_ANSWER_BYTES,
  ): Promise<HostAnswer> {
    const response = await fetch(url, {
      method,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      dispatcher: this.agent,
      redirect: "manual",
      signal: AbortSignal.timeout(HOST_TIMEOUT_MS),
    });
    return {
      status: response.status,
      headers: response.headers as unknown as Headers,
      text: await textOf(response.body, maxBytes),
    };
  }
}

/** A body as text, read up to `maxBytes`: null beyond, the rest never read. */
async function textOf(body: ReadableStream<Uint8Array> | null, maxBytes: number) {
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The JSON object of an answer, or undefined for anything else. */
function objectOf(answer: HostAnswer): Record<string, unknown> | undefined {
  if (answer.status !== 200 || answer.text === null) return undefined;
  try {
    const value: unknown = JSON.parse(answer.text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts an address names by itself, which no call needs to tell. */
const KNOWN_HOSTS = new Map<string, RepositoryHost>([
  ["github.com", "github"],
  ["gitlab.com", "gitlab"],
]);

/**
 * What each host answers that the others do not, in the order they win: Forgejo answers the
 * version route of Gitea too, so its own comes first. Each gets the token as its API takes it:
 * the token of the remote, sent to the server it was given for and nowhere else.
 */
const PROBES: {
  host: RepositoryHost;
  path: string;
  auth: (token: string) => Record<string, string>;
  is: (answer: HostAnswer) => boolean;
}[] = [
  {
    // GitHub Enterprise Server: its own header, or the version its meta route gives.
    host: "github",
    path: "/api/v3/meta",
    auth: (token) => ({ authorization: `Bearer ${token}` }),
    is: (answer) =>
      answer.headers.has("x-github-enterprise-version") ||
      typeof objectOf(answer)?.["installed_version"] === "string",
  },
  {
    host: "gitlab",
    path: "/api/v4/version",
    auth: (token) => ({ "private-token": token }),
    is: (answer) => {
      const body = objectOf(answer);
      return typeof body?.["version"] === "string" && typeof body["revision"] === "string";
    },
  },
  {
    host: "forgejo",
    path: "/api/forgejo/v1/version",
    auth: (token) => ({ authorization: `token ${token}` }),
    is: (answer) => typeof objectOf(answer)?.["version"] === "string",
  },
  {
    host: "gitea",
    path: "/api/v1/version",
    auth: (token) => ({ authorization: `token ${token}` }),
    is: (answer) => typeof objectOf(answer)?.["version"] === "string",
  },
];

/** Why a call to a host failed, in a few words. */
export function reasonOf(error: unknown): string {
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof RefusedAddress) return cause.message;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `no answer within ${HOST_TIMEOUT_MS / 1000} s`;
  }
  return cause instanceof Error ? cause.message : error instanceof Error ? error.message : "failed";
}

/**
 * What serves a remote (ADR 0029): told by its address, or asked of its API, with its token. A
 * server that answers none of their routes is a git server with no interface (`git`); one that
 * could not be asked is not recognized (424 `remote_unreachable`), rather than taken for one.
 */
export async function recognizeHost(
  client: Pick<HostClient, "get">,
  remoteUrl: string,
  token: string | undefined,
): Promise<RepositoryHost> {
  const url = new URL(remoteUrl);
  const known = KNOWN_HOSTS.get(url.hostname);
  if (known) return known;
  const answers = await Promise.all(
    PROBES.map(async (probe) => {
      try {
        const answer = await client.get(
          new URL(probe.path, url.origin),
          token === undefined ? {} : probe.auth(token),
        );
        return { host: probe.host, is: probe.is(answer) };
      } catch (error) {
        return { host: probe.host, failure: reasonOf(error) };
      }
    }),
  );
  const found = answers.find((answer) => "is" in answer && answer.is);
  if (found) return found.host;
  const failed = answers.find((answer) => "failure" in answer);
  if (failed && "failure" in failed) {
    throw new ExecutorError(
      FAILED_DEPENDENCY,
      "remote_unreachable",
      `The platform could not ask ${url.origin} what serves it: ${failed.failure}`,
    );
  }
  return "git";
}
