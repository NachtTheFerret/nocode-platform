import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isAllowedHost } from "#src/host-check";
import { startApp } from "#src/testing";

describe("the names the API answers under", () => {
  it.each([
    "localhost:3000",
    "LOCALHOST",
    "localhost.",
    "console.localhost:5173",
    "127.0.0.1:3000",
    "10.0.0.7",
    "[::1]:3000",
    "console.example.com",
    "Console.Example.com:443",
    "example.org",
    "api.example.org",
  ])("answers a request made to %s", (host) => {
    expect(isAllowedHost(host, ["console.example.com", ".example.org"])).toBe(true);
  });

  it.each([
    // A page of this name, made to resolve to 127.0.0.1 (DNS rebinding), would read the API.
    "rebind.attacker.example:3000",
    "example.com",
    "notexample.org",
    "localhost.attacker.example",
    "[not-an-address]:3000",
    "[::1",
    "",
  ])("refuses a request made to %s", (host) => {
    expect(isAllowedHost(host, ["console.example.com", ".example.org"])).toBe(false);
  });

  it("answers a request with no Host, which no browser sends", () => {
    expect(isAllowedHost(undefined, [])).toBe(true);
  });
});

describe("the API, under another name than its own", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ env: { ALLOWED_HOSTS: "console.example.com" } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("refuses a page of another site that a DNS rebinding points at it, before any route", async () => {
    const { body } = await request(app.getHttpServer())
      .get("/projects")
      .set("Host", "rebind.attacker.example:3000")
      .expect(403);

    expect(body).toEqual({ statusCode: 403, message: expect.stringMatching(/ALLOWED_HOSTS/) });
    await request(app.getHttpServer())
      .delete("/projects/0198f0b2-7f1c-7a3e-9b2d-4c5e6f708192")
      .set("Host", "rebind.attacker.example")
      .expect(403);
  });

  it("answers through the dev server, the tests, and the name of the site", async () => {
    await request(app.getHttpServer()).get("/projects").set("Host", "localhost:5173").expect(200);
    // supertest names the server by its address: 127.0.0.1:<port>.
    await request(app.getHttpServer()).get("/projects").expect(200);
    await request(app.getHttpServer())
      .get("/projects")
      .set("Host", "console.example.com")
      .expect(200);
  });
});
