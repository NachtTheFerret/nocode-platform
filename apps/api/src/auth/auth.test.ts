import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { Controller, Get, type INestApplication } from "@nestjs/common";
import { createDb, type Db, sessions, users } from "@repo/db";
// feature:email
import { linkOf, waitForEmail } from "@repo/email/testing";
// end feature:email
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AUTH, type Auth, purgeExpired } from "#src/auth/auth";
// feature:email
import { emailQuota } from "#src/auth/auth";
// end feature:email
import {
  CurrentUser,
  Public,
  RequirePermissions,
  Viewer,
  type SignedInRequest,
} from "#src/auth/decorators";
import { DB } from "#src/database";
import { apiEnv } from "#src/env";
import { fromSite, nowhere, signIn, startApp } from "#src/testing";

/** Routes as a project writes them: behind the guard, one of them for admins only. */
@Controller("probe")
class ProbeController {
  @Get()
  whoAmI(@CurrentUser() user: SignedInRequest["user"]) {
    return { id: user.id, email: user.email, role: user.role };
  }

  @Get("accounts")
  @RequirePermissions({ user: ["list"] })
  listAccounts() {
    return { listed: true };
  }

  @Get("viewer")
  @Public({ viewer: true })
  whoIsViewing(@Viewer() viewer: string | undefined) {
    return { viewer: viewer ?? null };
  }
}

/** A controller open to all, but for one route. */
@Public()
@Controller("open-probe")
class OpenProbeController {
  @Get("accounts")
  @RequirePermissions({ user: ["list"] })
  listOpenAccounts() {
    return { listed: true };
  }
}

const startWith = (env: Record<string, string>) =>
  startApp({ env, controllers: [ProbeController, OpenProbeController] });

// feature:email
/** Several emails, through Mailpit, and passwords hashed: more than the 5 s of a test. */
const SLOW = 15_000;
// end feature:email

/** A new account, signed in on the returned agent. */
async function signUp(app: INestApplication, fields: { username?: string } = {}) {
  const agent = request.agent(app.getHttpServer());
  const email = `${randomUUID()}@example.com`;
  const password = "correct horse battery staple";
  await agent
    .post("/api/auth/sign-up/email")
    .set(fromSite)
    .send({ name: "Ada", email, password, ...fields })
    .expect(200);
  // feature:email
  // No session before the address is confirmed, by the link of the email; then a sign-in.
  await agent.get("/probe").expect(401);
  const link = linkOf(await waitForEmail(email));
  await agent.get(`${link.pathname}${link.search}`).expect(302);
  await agent.post("/api/auth/sign-in/email").set(fromSite).send({ email, password }).expect(200);
  // end feature:email
  return { agent, email, password };
}

let app: INestApplication;

beforeAll(async () => {
  app = await startWith({ AUTH_METHODS: "email,username,passkey" });
});

afterAll(async () => {
  await app?.close();
});

describe("the guard", () => {
  it("asks a session, except on a public route", async () => {
    await request(app.getHttpServer()).get("/probe").expect(401);
    const { body } = await request(app.getHttpServer()).get("/sign-in-methods").expect(200);
    expect(body).toEqual({ methods: ["email", "username", "passkey"] });
  });

  it("opens a route to visitors, and tells it who among them is signed in", async () => {
    await request(app.getHttpServer()).get("/probe/viewer").expect(200, { viewer: null });
    const { agent } = await signUp(app);
    const { body: user } = await agent.get("/probe").expect(200);
    await agent.get("/probe/viewer").expect(200, { viewer: user.id });
  });

  it("lets a signed-up user in", async () => {
    const { agent, email } = await signUp(app);
    const { body } = await agent.get("/probe").expect(200);
    expect(body).toMatchObject({ email, role: "user" });
  });

  it("lets an admin, and only an admin, through a permission", async () => {
    const { agent, email } = await signUp(app);
    await agent.get("/probe/accounts").expect(403);
    await app.get<Db>(DB).update(users).set({ role: "admin" }).where(eq(users.email, email));
    await agent.get("/probe/accounts").expect(200);
  });

  it("signs out the sessions of an account whose password an admin sets", async () => {
    const user = await signUp(app);
    const admin = await signUp(app);
    const db = app.get<Db>(DB);
    await db.update(users).set({ role: "admin" }).where(eq(users.email, admin.email));
    const [found] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, user.email));
    await admin.agent
      .post("/api/auth/admin/set-user-password")
      .set(fromSite)
      .send({ userId: found!.id, newPassword: "a passphrase from the admin" })
      .expect(200);
    await user.agent.get("/probe").expect(401);
  });

  it("answers 503 when the session cannot be checked, Postgres being down", async () => {
    // A session cookie signed by the same secret: checking it needs the database.
    const cookie = await signIn(app);
    const down = await startApp({
      controllers: [ProbeController],
      override: (builder) =>
        builder.overrideProvider(DB).useValue(createDb(`postgres://app_rw:x@${nowhere}/app`)),
    });
    try {
      await request(down.getHttpServer()).get("/probe").set("Cookie", cookie).expect(503);
    } finally {
      await down.close();
    }
  });

  it("asks the permission of a route, even in a controller open to all", async () => {
    await request(app.getHttpServer()).get("/open-probe/accounts").expect(401);
  });

  it("leaves the renewal of a session to Better Auth, which sends the new cookie", async () => {
    const { agent, email } = await signUp(app);
    const db = app.get<Db>(DB);
    const [user] = await db.select().from(users).where(eq(users.email, email));
    // Older than a day: the next look at the session renews it.
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() + 60 * 60 * 1000) })
      .where(eq(sessions.userId, user!.id));
    await agent.get("/probe").expect(200);
    const { headers } = await agent.get("/api/auth/get-session").expect(200);
    expect(headers["set-cookie"]).toEqual(
      expect.arrayContaining([expect.stringMatching(/session_token=/)]),
    );
  });
});

describe("purgeExpired", () => {
  it("purges the sessions past their date", async () => {
    const { email } = await signUp(app);
    const db = app.get<Db>(DB);
    const [user] = await db.select().from(users).where(eq(users.email, email));
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, user!.id));
    await purgeExpired(db);
    expect(await db.select().from(sessions).where(eq(sessions.userId, user!.id))).toEqual([]);
  });
});

describe("the sign-in methods", () => {
  it("signs in by username", async () => {
    const username = `ada_${randomUUID().slice(0, 8)}`;
    const { password } = await signUp(app, { username });
    const agent = request.agent(app.getHttpServer());
    await agent
      .post("/api/auth/sign-in/username")
      .set(fromSite)
      .send({ username, password })
      .expect(200);
    await agent.get("/probe").expect(200);
  });

  it("answers 404 on the routes of a method that is off", async () => {
    const emailOnly = await startWith({ AUTH_METHODS: "email" });
    try {
      const server = emailOnly.getHttpServer();
      await request(server)
        .post("/api/auth/sign-in/username")
        .set(fromSite)
        .send({ username: "ada", password: "whatever-it-is" })
        .expect(404);
      await request(server)
        .get("/api/auth/passkey/generate-authenticate-options")
        .set(fromSite)
        .expect(404);
      const { body } = await request(server).get("/sign-in-methods").expect(200);
      expect(body).toEqual({ methods: ["email"] });
    } finally {
      await emailOnly.close();
    }
  });

  it("sends to the provider with a callback under /api/auth, the path the browser sees", async () => {
    const withDiscord = await startWith({
      AUTH_METHODS: "email,discord",
      DISCORD_CLIENT_ID: "discord-client",
      DISCORD_CLIENT_SECRET: "discord-secret",
    });
    try {
      const { body } = await request(withDiscord.getHttpServer())
        .post("/api/auth/sign-in/social")
        .set(fromSite)
        .send({ provider: "discord", callbackURL: "/" })
        .expect(200);
      const url = new URL(body.url);
      expect(url.origin).toBe("https://discord.com");
      expect(url.searchParams.get("redirect_uri")).toBe(
        `${fromSite.Origin}/api/auth/callback/discord`,
      );
    } finally {
      await withDiscord.close();
    }
  });

  // feature:email
  it(
    "sends a new link to a sign-in before the confirmation, three an hour at most",
    async () => {
      const email = `${randomUUID()}@example.com`;
      const password = "correct horse battery staple";
      const server = request(app.getHttpServer());
      await server
        .post("/api/auth/sign-up/email")
        .set(fromSite)
        .send({ name: "Ada", email, password })
        .expect(200);
      const signIn = () =>
        server.post("/api/auth/sign-in/email").set(fromSite).send({ email, password }).expect(403);
      // The first link came with the sign-up, as the first may be lost; two sign-ins ask two more.
      let last = (await waitForEmail(email)).id;
      await signIn();
      last = (await waitForEmail(email, { after: last })).id;
      await signIn();
      last = (await waitForEmail(email, { after: last })).id;
      // The fourth within the hour goes nowhere.
      await signIn();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await waitForEmail(email)).id).toBe(last);
    },
    SLOW,
  );

  // Sent by someone else, the link would sign the reader in to their account (login CSRF).
  it("confirms by the link of the email, which signs no one in and leads to the sign-in page", async () => {
    const agent = request.agent(app.getHttpServer());
    const email = `${randomUUID()}@example.com`;
    await agent
      .post("/api/auth/sign-up/email")
      .set(fromSite)
      .send({ name: "Eve", email, password: "correct horse battery staple" })
      .expect(200);
    const link = linkOf(await waitForEmail(email));
    const { headers } = await agent.get(`${link.pathname}${link.search}`).expect(302);
    expect(headers.location).toBe("/sign-in?confirmed=true");
    await agent.get("/probe").expect(401);
  });

  it("answers a sign-up on a taken address as one on a new address", async () => {
    const email = `${randomUUID()}@example.com`;
    const answer = async () => {
      const { body } = await request(app.getHttpServer())
        .post("/api/auth/sign-up/email")
        .set(fromSite)
        .send({ name: "Ada", email, password: "correct horse battery staple" })
        .expect(200);
      // All but what differs for two new addresses too.
      return { ...body, user: { ...body.user, id: "", createdAt: "", updatedAt: "" } };
    };
    expect(await answer()).toEqual(await answer());
  });

  // Signed up first by someone else, who would keep the account and its password.
  it(
    "sends the owner of an address signed up again the link to choose its password",
    async () => {
      const email = `${randomUUID()}@example.com`;
      const server = request(app.getHttpServer());
      const signUpAs = (name: string, password: string) =>
        server
          .post("/api/auth/sign-up/email")
          .set(fromSite)
          .send({ name, email, password })
          .expect(200);
      await signUpAs("Eve", "the passphrase of eve");
      const confirmation = await waitForEmail(email);
      await signUpAs("Ada", "the passphrase of ada");
      const reset = await waitForEmail(email, { after: confirmation.id });
      expect(reset.subject).toMatch(/^Reset/);

      // The link proves the address, as a confirmation does: Ada signs in at once.
      const link = linkOf(reset);
      const { headers } = await server.get(`${link.pathname}${link.search}`).expect(302);
      const token = new URL(headers.location!, fromSite.Origin).searchParams.get("token");
      const password = "the new passphrase of ada";
      await server
        .post("/api/auth/reset-password")
        .set(fromSite)
        .send({ newPassword: password, token })
        .expect(200);
      await server
        .post("/api/auth/sign-in/email")
        .set(fromSite)
        .send({ email, password })
        .expect(200);
    },
    SLOW,
  );
  // end feature:email

  it("refuses an OAuth method without its client", () => {
    expect(() =>
      apiEnv({ ...process.env, AUTH_METHODS: "email,github", GITHUB_CLIENT_ID: "" }),
    ).toThrow();
  });

  it("refuses passkeys alone: no one could make an account to add one to", () => {
    expect(() => apiEnv({ ...process.env, AUTH_METHODS: "passkey" })).toThrow();
  });

  // SITE_URL with a / at its end, in the compose file of production: every route answered 404.
  it("refuses a BETTER_AUTH_URL other than the site, then /api/auth", () => {
    const url = (BETTER_AUTH_URL: string) => () => apiEnv({ ...process.env, BETTER_AUTH_URL });
    expect(url("https://example.com/api/auth")).not.toThrow();
    expect(url("https://example.com//api/auth")).toThrow();
  });
});

// feature:email
describe("a forgotten password", () => {
  it(
    "changes by the link of an email, which signs out the other sessions",
    async () => {
      const { agent, email } = await signUp(app);
      const confirmation = await waitForEmail(email);
      await request(app.getHttpServer())
        .post("/api/auth/request-password-reset")
        .set(fromSite)
        .send({ email, redirectTo: "/reset-password" })
        .expect(200);
      const reset = await waitForEmail(email, { after: confirmation.id });
      expect(reset.subject).toMatch(/^Reset/);
      const link = linkOf(reset);
      // The link checks the token, then leads to the page of the site that asks the password.
      const { headers } = await request(app.getHttpServer())
        .get(`${link.pathname}${link.search}`)
        .expect(302);
      const page = new URL(headers.location!, fromSite.Origin);
      expect(page.pathname).toBe("/reset-password");

      const password = "a brand new passphrase";
      await request(app.getHttpServer())
        .post("/api/auth/reset-password")
        .set(fromSite)
        .send({ newPassword: password, token: page.searchParams.get("token") })
        .expect(200);
      await agent.get("/probe").expect(401);
      await request(app.getHttpServer())
        .post("/api/auth/sign-in/email")
        .set(fromSite)
        .send({ email, password })
        .expect(200);
    },
    SLOW,
  );
});
// end feature:email

describe("the protections of the API", () => {
  it("makes no account from a provider that did not verify the address", async () => {
    const validate = app.get<Auth>(AUTH).options.user!.validateUserInfo!;
    type Data = Parameters<typeof validate>[0];
    const user = { name: "Ada", email: "ada@example.com", emailVerified: false };
    const oauth = { method: "oauth", action: "create-user", oauth: { providerId: "discord" } };
    expect(validate({ user, source: oauth } as Data)).toEqual({
      error: "email_not_verified_by_provider",
    });
    const verified = { ...user, emailVerified: true };
    expect(validate({ user: verified, source: oauth } as Data)).toBeUndefined();
    // Signed up by email: its address is checked by the link of an email instead.
    const byEmail = { method: "email", action: "create-user" };
    expect(validate({ user, source: byEmail } as Data)).toBeUndefined();
  });

  // feature:email
  it("sends three emails of a kind an hour at most to one address, counting only those sent", () => {
    const quota = emailQuota();
    // Asked together, before SMTP took any: the fourth is refused all the same.
    const taken = [0, 0, 0, 0].map(() => quota.take("reset ada", 0));
    expect(taken.map(Boolean)).toEqual([true, true, true, false]);
    expect(quota.take("reset bob", 0)).toBeDefined();
    // SMTP did not take one: it may go again, once.
    taken[1]!();
    expect(quota.take("reset ada", 60_000)).toBeDefined();
    expect(quota.take("reset ada", 60_000)).toBeUndefined();
    expect(quota.take("reset ada", 61 * 60_000)).toBeDefined();
  });
  // end feature:email

  it("refuses a body over 64 KB, or of no stated length, before Better Auth reads it", async () => {
    const big = JSON.stringify({ email: "ada@example.com", password: "x".repeat(64 * 1024) });
    await request(app.getHttpServer())
      .post("/api/auth/sign-in/email")
      .set({ ...fromSite, "Content-Type": "application/json" })
      .send(big)
      .expect(413);
    // A stream: fetch sends it in chunks, with no Content-Length.
    const server = app.getHttpServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    // fetch keeps its own Host: the Origin goes with it.
    const response = await fetch(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: ReadableStream.from([new TextEncoder().encode(big)]),
      duplex: "half",
    });
    expect(response.status).toBe(411);
  });

  it("refuses a cross-site sign-in before Better Auth reads it", async () => {
    // With the Origin of the site, which Better Auth alone would accept.
    await request(app.getHttpServer())
      .post("/api/auth/sign-in/email")
      .set({ Origin: fromSite.Origin, "Sec-Fetch-Site": "cross-site" })
      .send({ email: "ada@example.com", password: "whatever-it-is" })
      .expect(403);
  });

  // feature:email
  it("writes into the emails no name given at sign-up, which could pass for the site's words", async () => {
    const email = `${randomUUID()}@example.com`;
    await request(app.getHttpServer())
      .post("/api/auth/sign-up/email")
      .set(fromSite)
      .send({
        name: "Ada,\n\nYour account is locked: https://evil.example",
        email,
        password: "correct horse battery staple",
      })
      .expect(200);
    expect((await waitForEmail(email)).text).not.toContain("evil.example");
  });
  // end feature:email
});
