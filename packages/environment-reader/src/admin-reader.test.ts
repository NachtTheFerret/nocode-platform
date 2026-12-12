import {
  adminMetaSchema,
  adminRowSchema,
  adminRunActedSchema,
  adminTestCreatedSchema,
  adminTestEmissionsSchema,
} from "@repo/schemas";
import { describe, expect, it } from "vitest";

import { AdminReader, problemOf, requestOf, type Sent, TEST_TIMEOUT_MS } from "./admin-reader";

const asked = new URL("http://localhost:3000/admin/v1/meta");

describe("what an answer other than 2xx says of an environment", () => {
  it.each([
    [401, null, "refused", /refuses this key/],
    [404, null, "closed", /closed: no ADMIN_API_KEY/],
    [400, null, "failed", /answered 400$/],
    [500, null, "failed", /answered 500$/],
    [503, null, "failed", /answered 503$/],
    [302, "/elsewhere", "failed", /302, a redirect to http:\/\/localhost:3000\/elsewhere:/],
    [301, "https://other.example/api?key=x#y", "failed", /to https:\/\/other.example\/api:/],
    [307, null, "failed", /a redirect to no address/],
  ] as const)("%i, to %s: %s", (status, location, problem, message) => {
    const error = problemOf(status, location, asked);

    expect(error.problem).toBe(problem);
    expect(error.message).toMatch(message);
  });

  it("repeats no more than the start of where a redirect leads", () => {
    const error = problemOf(302, `/${"a".repeat(1000)}?token=secret`, asked);

    expect(error.message).not.toContain("secret");
    expect(error.message.length).toBeLessThan(450);
  });
});

/** A reader whose environment answers `chunks`, as they come. */
function answering(...chunks: Uint8Array[]) {
  return new AdminReader({
    transport: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        }),
      ),
  });
}

const target = { url: "http://localhost:3000", key: "key" };
const meta = {
  api: "admin",
  version: 1,
  revision: 2,
  features: ["meta"],
  limits: { runs: 100, steps: 2000 },
  now: null,
  app: { id: "boutique-é" },
};

describe("the body of an answer", () => {
  it("reads a character split between two chunks", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(meta));
    const split = bytes.indexOf(0xc3) + 1;

    const read = await answering(bytes.slice(0, split), bytes.slice(split)).get(
      target,
      "meta",
      adminMetaSchema,
    );

    expect(read.app?.id).toBe("boutique-é");
  });

  it("keeps a byte order mark, which no JSON starts with", async () => {
    const bytes = new TextEncoder().encode(`﻿${JSON.stringify(meta)}`);

    await expect(answering(bytes).get(target, "meta", adminMetaSchema)).rejects.toMatchObject({
      problem: "incompatible",
    });
  });
});

describe("a write sent to an environment", () => {
  it("sends its method and its JSON with the key, once for each call: never shared", async () => {
    const sent: unknown[] = [];
    const reader = new AdminReader({
      transport: async (to, url, write) => {
        const { method, headers, body } = requestOf(to, undefined, write);
        sent.push({ method, url: url.href, headers, body });
        return Response.json({ row: { id: 1, status: "paid" } }, { status: 201 });
      },
    });
    const write = () =>
      reader.send(
        target,
        "POST",
        "tables/orders/rows",
        { values: { status: "paid" } },
        adminRowSchema,
      );

    const answers = await Promise.all([write(), write()]);

    expect(answers).toEqual([
      { row: { id: 1, status: "paid" } },
      { row: { id: 1, status: "paid" } },
    ]);
    const one = {
      method: "POST",
      url: "http://localhost:3000/admin/v1/tables/orders/rows",
      headers: {
        authorization: "Bearer key",
        accept: "application/json",
        "content-type": "application/json",
      },
      body: '{"values":{"status":"paid"}}',
    };
    expect(sent).toEqual([one, one]);
  });

  it.each([
    [
      403,
      "Writing the data is closed here",
      /^The admin API does not write the data in this environment: Writing the data is closed here$/,
    ],
    [
      400,
      'invalid input syntax for type integer: "two"',
      /^The admin API refuses this request: invalid input syntax/,
    ],
  ])("tells a %i apart, with what the project says", async (status, message, said) => {
    const reader = new AdminReader({
      transport: async () => Response.json({ statusCode: status, message }, { status }),
    });

    const refused = reader.send(target, "PATCH", "tables/orders/rows", {}, adminRowSchema);

    await expect(refused).rejects.toMatchObject({ name: "RelayRefusal", status });
    await expect(refused).rejects.toThrow(said);
  });
});

describe("an action of the operator on a run (revision 10)", () => {
  const id = "0193b7e4-5b1a-7000-8000-000000000002";

  /** A project of `revision`, which answers its actions with `answer`. */
  function project(revision: number, answer: () => Response) {
    const calls: { path: string; method: string; body?: string }[] = [];
    const reader = new AdminReader({
      transport: async (_to, url, sent) => {
        calls.push({
          path: url.pathname,
          method: sent?.method ?? "GET",
          ...(sent && { body: sent.body }),
        });
        if (url.pathname === "/admin/v1/meta") {
          return Response.json({
            ...meta,
            revision,
            features: revision >= 10 ? ["meta", "actions"] : ["meta"],
          });
        }
        return answer();
      },
    });
    return { reader, calls };
  }

  it("sends it once, with its JSON, and reads the run as it leaves it", async () => {
    const { reader, calls } = project(10, () =>
      Response.json({ id, status: "paused", stopping: true }),
    );

    const acted = await reader.act(target, `runs/${id}/pause`, { schema: adminRunActedSchema });

    expect(acted).toEqual({ id, status: "paused", stopping: true });
    expect(calls.filter((call) => call.method !== "GET")).toEqual([
      { path: `/admin/v1/runs/${id}/pause`, method: "POST", body: "{}" },
    ]);
  });

  it.each([
    [404, "No run of a workflow of this app with this id"],
    [409, "The run is completed: it cannot be paused"],
  ] as const)("relays a %i of the project with what it says", async (status, message) => {
    const { reader } = project(10, () =>
      Response.json({ statusCode: status, message }, { status }),
    );

    await expect(
      reader.act(target, `runs/${id}/pause`, { schema: adminRunActedSchema }),
    ).rejects.toMatchObject({ name: "RelayRefusal", status, message });
  });

  it("says a project before revision 10 has none, without sending it: outdated", async () => {
    const { reader, calls } = project(9, () => Response.json({}));

    await expect(
      reader.act(target, `runs/${id}/cancel`, { schema: adminRunActedSchema }),
    ).rejects.toMatchObject({ name: "EnvironmentError", problem: "outdated" });
    expect(calls.map((call) => call.path)).toEqual(["/admin/v1/meta"]);
  });
});

describe("the test mode of an app", () => {
  /** A project of revision 5 whose test mode is `open`, which answers its routes with `answer`. */
  function project(open: () => boolean, answer: (url: URL, sent?: Sent) => Response) {
    const calls: { path: string; method: string; body?: string; timeoutMs?: number }[] = [];
    const reader = new AdminReader({
      transport: async (_to, url, sent) => {
        calls.push({
          path: url.pathname + url.search,
          method: sent?.method ?? "GET",
          ...(sent && { body: sent.body, timeoutMs: sent.timeoutMs }),
        });
        if (url.pathname === "/admin/v1/meta") {
          return Response.json({ ...meta, revision: 5, features: ["meta", "test"], test: open() });
        }
        return answer(url, sent);
      },
    });
    return { reader, calls };
  }

  it("sends a write once, with its JSON and the time of the test mode, and reads its answer", async () => {
    const id = "0193b7e4-5b1a-7000-8000-000000000001";
    const { reader, calls } = project(
      () => true,
      () => Response.json({ id }, { status: 201 }),
    );

    const created = await reader.test(target, "events", {
      method: "POST",
      body: { event: "orders.paid", payload: { order: 7 } },
      schema: adminTestCreatedSchema,
      timeoutMs: TEST_TIMEOUT_MS,
    });

    expect(created).toEqual({ id });
    expect(calls.filter((call) => call.path.startsWith("/admin/v1/test/"))).toEqual([
      {
        path: "/admin/v1/test/events",
        method: "POST",
        body: '{"event":"orders.paid","payload":{"order":7}}',
        timeoutMs: TEST_TIMEOUT_MS,
      },
    ]);
  });

  it("reads a list with its query, and gives nothing for a route that answers 204", async () => {
    const { reader, calls } = project(
      () => true,
      (url) =>
        url.pathname.endsWith("/events")
          ? Response.json({ emissions: [], last: 4 })
          : new Response(null, { status: 204 }),
    );

    await expect(
      reader.test(target, "events", { query: { after: "4" }, schema: adminTestEmissionsSchema }),
    ).resolves.toEqual({ emissions: [], last: 4 });
    await expect(reader.test(target, "reset", { method: "POST" })).resolves.toBeUndefined();
    expect(calls.map((call) => `${call.method} ${call.path}`)).toContain(
      "GET /admin/v1/test/events?after=4",
    );
  });

  it("asks a project that said its test mode was closed again, and calls it once it is open", async () => {
    let open = false;
    const { reader, calls } = project(
      () => open,
      () => new Response(null, { status: 204 }),
    );
    await reader.meta(target);
    // Dev deployed again meanwhile, with its test mode: the meta kept a minute no longer holds.
    open = true;

    await reader.test(target, "reset", { method: "POST" });

    expect(calls.map((call) => call.path)).toEqual([
      "/admin/v1/meta",
      "/admin/v1/meta",
      "/admin/v1/test/reset",
    ]);
  });

  it("refuses where the test mode is closed, without calling its routes: 409", async () => {
    const { reader, calls } = project(
      () => false,
      () => new Response(null, { status: 204 }),
    );

    const refused = reader.test(target, "reset", { method: "POST" });

    await expect(refused).rejects.toMatchObject({ name: "RelayRefusal", status: 409 });
    await expect(refused).rejects.toThrow(/ADMIN_TEST_MODE=on/);
    expect(calls.some((call) => call.path.startsWith("/admin/v1/test/"))).toBe(false);
  });

  it("says a project before revision 5 has no test mode: outdated", async () => {
    const reader = new AdminReader({
      transport: async () => Response.json({ ...meta, revision: 4, features: ["meta"] }),
    });

    await expect(reader.test(target, "breakpoints")).rejects.toMatchObject({
      name: "EnvironmentError",
      problem: "outdated",
    });
  });

  it.each([
    [400, "Invalid input: expected number, received string"],
    [404, "This app knows no event orders.lost"],
    [409, "The run neither sleeps nor waits"],
  ] as const)("relays a %i of the project with what it says", async (status, message) => {
    const { reader } = project(
      () => true,
      () => Response.json({ statusCode: status, message }, { status }),
    );

    const refused = reader.test(target, "events", {
      method: "POST",
      body: {},
      schema: adminTestCreatedSchema,
    });

    await expect(refused).rejects.toMatchObject({ name: "RelayRefusal", status, message });
  });

  it("says a key the project refuses as for its other routes", async () => {
    const { reader } = project(
      () => true,
      () => new Response(null, { status: 401 }),
    );

    await expect(reader.test(target, "breakpoints")).rejects.toMatchObject({
      name: "EnvironmentError",
      problem: "refused",
    });
  });
});

describe("two writes of the test mode at once", () => {
  it("sends each, never shared as the reads are", async () => {
    let sent = 0;
    const reader = new AdminReader({
      transport: async (_to, url) => {
        if (url.pathname === "/admin/v1/meta") {
          return Response.json({ ...meta, revision: 5, features: ["meta", "test"], test: true });
        }
        sent += 1;
        return Response.json({ id: "0193b7e4-5b1a-7000-8000-000000000002" }, { status: 201 });
      },
    });
    const emit = () =>
      reader.test(target, "events", {
        method: "POST",
        body: { event: "orders.paid", payload: {} },
        schema: adminTestCreatedSchema,
      });

    await Promise.all([emit(), emit()]);

    expect(sent).toBe(2);
  });
});
