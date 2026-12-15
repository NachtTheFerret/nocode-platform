import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { apiEnv } from "#src/env";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { nowhere } from "#src/testing";

const SECRET = "cd".repeat(32);
const PROJECT = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708192";

/** What the fake executor answers next, and what it received. */
let answer: { status: number; body?: object } = { status: 200, body: {} };
const received: { method?: string; url?: string; authorization?: string; body: string }[] = [];

const server = createServer(async (request: IncomingMessage, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  received.push({
    method: request.method,
    url: request.url,
    authorization: request.headers.authorization,
    body,
  });
  response.statusCode = answer.status;
  if (answer.body) {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(answer.body));
  } else {
    response.end();
  }
});

let client: ExecutorClient;

// An empty value is no value: the env reads it as unset.
const clientAt = (url: string, secret: string | null = SECRET) =>
  new ExecutorClient(apiEnv({ ...process.env, EXECUTOR_URL: url, EXECUTOR_SECRET: secret ?? "" }));

async function failure(call: Promise<unknown>) {
  const error = await call.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ExecutorError);
  return error as ExecutorError;
}

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  client = clientAt(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
});

beforeEach(() => {
  received.length = 0;
  answer = { status: 200, body: {} };
});

afterAll(() => {
  server.close();
});

describe("ExecutorClient", () => {
  it("sends the secret, the project and the body, and gives the answer", async () => {
    answer = { status: 201, body: { defaultBranch: "main", remote: null, branches: [] } };
    const workspace = await client.createWorkspace(PROJECT, {
      defaultBranch: "main",
      remote: { url: "https://git.example.com/a.git", token: "a-token" },
    });
    expect(workspace).toEqual({ defaultBranch: "main", remote: null, branches: [] });
    expect(received).toEqual([
      {
        method: "PUT",
        url: `/v1/projects/${PROJECT}/workspace`,
        authorization: `Bearer ${SECRET}`,
        body: JSON.stringify({
          defaultBranch: "main",
          remote: { url: "https://git.example.com/a.git", token: "a-token" },
        }),
      },
    ]);
  });

  it("puts the branch and the path of a read in the query", async () => {
    answer = { status: 200, body: { branch: "feature/a b", path: "src", entries: [] } };
    await client.tree(PROJECT, "feature/a b", "src/é");
    expect(received[0]!.url).toBe(
      `/v1/projects/${PROJECT}/tree?branch=feature%2Fa+b&path=src%2F%C3%A9`,
    );
  });

  it("takes a 204 as nothing to read", async () => {
    answer = { status: 204 };
    await expect(client.deleteWorkspace(PROJECT)).resolves.toBeUndefined();
  });

  it("gives the code of a conflict, and the reason of a remote that failed", async () => {
    answer = {
      status: 409,
      body: { status: 409, title: "The remote moved", code: "remote_moved" },
    };
    expect(await failure(client.fetch(PROJECT, undefined))).toMatchObject({
      statusCode: 409,
      problem: "remote_moved",
      message: "The remote moved",
    });
    for (const [reason, problem] of [
      ["auth", "remote_auth"],
      ["unreachable", "remote_unreachable"],
      ["other", "remote_failed"],
    ] as const) {
      answer = { status: 502, body: { status: 502, title: "Remote", reason } };
      expect(await failure(client.fetch(PROJECT, "t"))).toMatchObject({ statusCode: 424, problem });
    }
    answer = { status: 504, body: { status: 504, title: "The command took too long" } };
    expect(await failure(client.fetch(PROJECT, "t"))).toMatchObject({
      statusCode: 424,
      problem: "remote_unreachable",
    });
  });

  it("gives the refusals of a merge, with the files of a conflict (ADR 0029)", async () => {
    const input = {
      source: "dev",
      target: "main",
      expected: { source: "a".repeat(40), target: "b".repeat(40) },
      message: "Merge branch 'dev' into main",
      author: { name: "Grace", email: "grace@example.com" },
    };
    answer = {
      status: 409,
      body: { status: 409, title: "Merging conflicts", code: "merge_conflict", paths: ["a.ts"] },
    };
    expect(await failure(client.mergeBranches(PROJECT, input))).toMatchObject({
      statusCode: 409,
      problem: "merge_conflict",
      paths: ["a.ts"],
    });
    expect(received.at(-1)).toMatchObject({
      method: "POST",
      url: `/v1/projects/${PROJECT}/branch-merges`,
    });
    expect(JSON.parse(received.at(-1)!.body)).toEqual(input);
    for (const code of [
      "unrelated_histories",
      "up_to_date",
      "migrations_unreadable",
      "migrations_changed",
    ] as const) {
      answer = { status: 409, body: { status: 409, title: "No merge", code } };
      expect(await failure(client.mergeBranches(PROJECT, input))).toMatchObject({
        problem: code,
      });
    }
    answer = {
      status: 502,
      body: { status: 502, title: "The remote refused the push", reason: "refused" },
    };
    expect(await failure(client.mergeBranches(PROJECT, input))).toMatchObject({
      statusCode: 424,
      problem: "remote_refused",
    });

    answer = { status: 200, body: { state: "merge" } };
    await client.compare(PROJECT, "dev", "feature/a b");
    expect(received.at(-1)?.url).toBe(
      `/v1/projects/${PROJECT}/comparison?source=dev&target=feature%2Fa+b`,
    );
    // At the commits of a merge done; into a target that was absent, its source's alone.
    const at = { source: "a".repeat(40), target: "b".repeat(40) };
    const merged = `/v1/projects/${PROJECT}/comparison?source=dev&target=main&sourceCommit=${at.source}`;
    await client.compare(PROJECT, "dev", "main", at);
    expect(received.at(-1)?.url).toBe(`${merged}&targetCommit=${at.target}`);
    await client.compare(PROJECT, "dev", "main", { ...at, target: null });
    expect(received.at(-1)?.url).toBe(merged);
  });

  it("passes on what the executor refuses of the request", async () => {
    for (const [status, problem] of [
      [400, "invalid"],
      [404, "not_found"],
      [413, "too_large"],
    ] as const) {
      answer = { status, body: { status, title: "Refused" } };
      expect(await failure(client.file(PROJECT, "main", "a.ts"))).toMatchObject({
        statusCode: status,
        problem,
      });
    }
  });

  it("is unavailable when the executor refuses the secret, or does not answer", async () => {
    for (const status of [401, 503]) {
      answer = { status, body: { status, title: "Wrong or missing secret" } };
      expect(await failure(client.describeWorkspace(PROJECT))).toMatchObject({
        statusCode: 503,
        problem: "executor_unavailable",
      });
    }
    expect(await failure(clientAt(`http://${nowhere}`).describeWorkspace(PROJECT))).toMatchObject({
      statusCode: 503,
      problem: "executor_unavailable",
    });
  });

  it("asks nothing without its secret", async () => {
    const error = await failure(clientAt(`http://${nowhere}`, null).describeWorkspace(PROJECT));
    expect(error).toMatchObject({ statusCode: 503, problem: "executor_unavailable" });
    expect(error.message).toContain("EXECUTOR_SECRET");
  });
});
