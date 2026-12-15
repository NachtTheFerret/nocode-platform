import { lookup } from "node:dns";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { apiEnv } from "#src/env";
import { ExecutorError } from "#src/projects/executor-client";
import { HostClient, recognizeHost } from "#src/projects/repository-hosts";

describe("the calls of the platform to a host", () => {
  // A host on this machine, which counts what it is asked.
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? "");
    if (request.url === "/moved") {
      response.writeHead(302, { location: "/elsewhere" }).end();
    } else if (request.url === "/large") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: "x".repeat(100 * 1024) }));
    } else if (request.url === "/echo") {
      // What it was sent, given back: the method, the type and the body.
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        response.writeHead(201, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            method: request.method,
            type: request.headers["content-type"],
            body: JSON.parse(body),
          }),
        );
      });
    } else if (request.url === "/api/v1/version") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: "1.25.1" }));
    } else {
      response.writeHead(404).end();
    }
  });
  let origin: string;
  const clients: HostClient[] = [];
  const clientOf = (addresses: "any" | "public") => {
    const client = new HostClient(
      apiEnv({ ...process.env, ENVIRONMENT_ADDRESSES: addresses }),
      lookup,
    );
    clients.push(client);
    return client;
  };

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    paths.length = 0;
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.onApplicationShutdown()));
    server.close();
  });

  it("sends a call with its method and a JSON body, and reads an answer up to the size asked", async () => {
    const client = clientOf("any");
    const echoed = await client.send(
      "POST",
      new URL("/echo", origin),
      { authorization: "Bearer jeton" },
      { title: "Les commandes" },
    );
    expect(echoed.status).toBe(201);
    expect(JSON.parse(echoed.text!)).toEqual({
      method: "POST",
      type: "application/json",
      body: { title: "Les commandes" },
    });
    // Over the 64 KiB of a version, within the size a list of requests is given.
    const large = await client.send("GET", new URL("/large", origin), {}, undefined, 1024 * 1024);
    expect(large.text?.length).toBeGreaterThan(100 * 1024);
  });

  it("follows no redirect, and reads no answer over 64 KiB", async () => {
    const client = clientOf("any");
    const moved = await client.get(new URL("/moved", origin), {});
    expect(moved.status).toBe(302);
    const large = await client.get(new URL("/large", origin), {});
    expect(large).toMatchObject({ status: 200, text: null });
    expect(paths).toEqual(["/moved", "/large"]);
  });

  it("connects only where ENVIRONMENT_ADDRESSES lets it, as the calls to environments", async () => {
    await expect(
      recognizeHost(clientOf("any"), `${origin}/team/shop.git`, undefined),
    ).resolves.toBe("gitea");
    paths.length = 0;

    const refusal = await recognizeHost(
      clientOf("public"),
      `${origin}/team/shop.git`,
      undefined,
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ExecutorError);
    expect(refusal).toMatchObject({ statusCode: 502, problem: "remote_unreachable" });
    expect((refusal as Error).message).toContain("does not connect to 127.0.0.1");
    expect(paths).toEqual([]);
  });
});
