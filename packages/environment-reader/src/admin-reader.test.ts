import { adminMetaSchema } from "@repo/schemas";
import { describe, expect, it } from "vitest";

import { AdminReader, problemOf } from "./admin-reader";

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
