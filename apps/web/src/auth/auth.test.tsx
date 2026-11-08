import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  getCheckHealthMockHandler,
  getListSignInMethodsMockHandler,
} from "#src/api/generated/api.msw";
import { authClient } from "#src/auth/client";
import { mockApi, renderApp } from "#src/testing";

// The auth pages against MSW, which answers for Better Auth under /api/auth.

const now = new Date().toISOString();

function sessionAs(role: string) {
  return {
    session: {
      id: "s1",
      userId: "u1",
      token: "t1",
      expiresAt: now,
      createdAt: now,
      updatedAt: now,
    },
    user: {
      id: "u1",
      name: "Ada",
      email: "ada@example.com",
      emailVerified: true,
      role,
      createdAt: now,
      updatedAt: now,
    },
  };
}

/** Better Auth with one account, signed out until it signs in with its password. */
function account() {
  let session: ReturnType<typeof sessionAs> | null = null;
  return [
    http.get("*/api/auth/get-session", () => HttpResponse.json(session)),
    http.post("*/api/auth/sign-in/email", async ({ request }) => {
      const { password } = (await request.json()) as { password: string };
      if (password !== "correct horse battery staple") {
        return HttpResponse.json(
          { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
          { status: 401 },
        );
      }
      session = sessionAs("user");
      return HttpResponse.json({ redirect: false, token: "t1", user: session.user });
    }),
  ];
}

const worker = mockApi(getListSignInMethodsMockHandler({ methods: ["email"] }));

describe("a private page", () => {
  it("sends a visitor to the sign-in page, then back once signed in", async () => {
    worker.use(
      ...account(),
      http.get("*/api/auth/list-accounts", () =>
        HttpResponse.json([
          { id: "a1", providerId: "credential", accountId: "u1", userId: "u1", scopes: [] },
        ]),
      ),
    );
    const screen = await renderApp("/account");
    await expect.element(screen.getByRole("heading", { name: "Sign in" })).toBeVisible();

    await screen.getByLabelText("Email").fill("ada@example.com");
    await screen.getByLabelText("Password").fill("wrong");
    await screen.getByRole("button", { name: "Sign in" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Invalid email or password");
    // Disabled while it was sent, the button kept the focus.
    await expect.element(screen.getByRole("button", { name: "Sign in" })).toHaveFocus();

    await screen.getByLabelText("Password").fill("correct horse battery staple");
    await screen.getByRole("button", { name: "Sign in" }).click();
    // The new page is named, and its heading has the focus, which a screen reader reads.
    await expect.element(screen.getByRole("heading", { name: "Your account" })).toHaveFocus();
    await expect.poll(() => document.title).toBe("Your account");
  });

  it("goes back to the sign-in page when the session ends elsewhere", async () => {
    let session: ReturnType<typeof sessionAs> | null = sessionAs("user");
    worker.use(
      http.get("*/api/auth/get-session", () => HttpResponse.json(session)),
      http.get("*/api/auth/list-accounts", () => HttpResponse.json([])),
    );
    const screen = await renderApp("/account");
    await expect.element(screen.getByRole("heading", { name: "Your account" })).toBeVisible();
    // Signed out in another tab: the session is checked again when this one comes back.
    session = null;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.element(screen.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });

  it("shows nothing of the previous user to the next one", async () => {
    const admin = sessionAs("admin");
    let session: typeof admin | null = admin;
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    onTestFinished(() => open());
    worker.use(
      http.get("*/api/auth/get-session", () => HttpResponse.json(session)),
      http.post("*/api/auth/sign-in/email", () => {
        session = { ...admin, user: { ...admin.user, id: "u2", email: "eve@example.com" } };
        return HttpResponse.json({ redirect: false, token: "t2", user: session.user });
      }),
      // The list of the next admin is slow to come: the cache would show that of Ada.
      http.get("*/api/auth/admin/list-users", () =>
        session?.user.id === "u2"
          ? opened.then(() => HttpResponse.json({ users: [], total: 0 }))
          : HttpResponse.json({
              users: [{ ...sessionAs("user").user, id: "u3", email: "bob@example.com" }],
              total: 1,
            }),
      ),
    );
    const screen = await renderApp("/admin");
    await expect.element(screen.getByText("bob@example.com")).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Ada" })).toBeVisible();
    // Signed out in another tab, which tells this one; then someone else signs in here.
    session = null;
    authClient.$store.notify("$sessionSignal");
    await screen.getByLabelText("Email").fill("eve@example.com");
    await screen.getByLabelText("Password").fill("correct horse battery staple");
    await screen.getByRole("button", { name: "Sign in" }).click();
    await expect.element(screen.getByRole("heading", { name: "Accounts" })).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Loading…");
  });

  it("tells a failed session check apart from a visitor", async () => {
    worker.use(http.get("*/api/auth/get-session", () => new HttpResponse(null, { status: 503 })));
    const screen = await renderApp("/account");
    await expect.element(screen.getByRole("alert")).toMatchTextContent(/could not be checked/);

    worker.resetHandlers();
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByRole("heading", { name: "Sign in" })).toHaveFocus();
  });
});

describe("the sign-in page", () => {
  it("leaves the focus where the browser put it on the first page", async () => {
    const screen = await renderApp("/sign-in");
    await expect.element(screen.getByLabelText("Email")).toBeVisible();
    expect(document.activeElement).toBe(document.body);
  });

  it("signs in with a username typed with spaces around it", async () => {
    const sent: unknown[] = [];
    worker.use(
      getListSignInMethodsMockHandler({ methods: ["email", "username"] }),
      http.post("*/api/auth/sign-in/username", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ code: "INVALID_USERNAME_OR_PASSWORD" }, { status: 401 });
      }),
    );
    const screen = await renderApp("/sign-in");
    await screen.getByLabelText("Email or username").fill(" ada ");
    await screen.getByLabelText("Password").fill("correct horse battery staple");
    await screen.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => sent).toEqual([expect.objectContaining({ username: "ada" })]);
  });

  // A browser reads both as //evil.example.
  it.each(["//evil.example", "/\\evil.example"])(
    "leads back to a page of the site only, never to another site: %s",
    async (target) => {
      worker.use(...account(), getCheckHealthMockHandler());
      const screen = await renderApp(`/sign-in?redirect=${encodeURIComponent(target)}`);
      await screen.getByLabelText("Email").fill("ada@example.com");
      await screen.getByLabelText("Password").fill("correct horse battery staple");
      await screen.getByRole("button", { name: "Sign in" }).click();
      await expect.element(screen.getByRole("heading", { name: "Home" })).toBeVisible();
    },
  );

  it("offers the methods the API lists, and only those", async () => {
    worker.use(getListSignInMethodsMockHandler({ methods: ["passkey", "github"] }));
    const screen = await renderApp("/sign-in");
    await expect
      .element(screen.getByRole("button", { name: "Sign in with a passkey" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
    await expect.element(screen.getByLabelText("Password")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Sign in with Discord")).not.toBeInTheDocument();
  });

  it("shows the code of a failure from the link, never a text the link wrote", async () => {
    const screen = await renderApp("/sign-in?error=Your%20account%20is%20locked%2C%20call%20us");
    await expect.element(screen.getByLabelText("Email")).toBeVisible();
    await expect.element(screen.getByText(/account is locked/)).not.toBeInTheDocument();
  });

  it("comes back from a provider that failed with the page to go to", async () => {
    const sent: unknown[] = [];
    worker.use(
      getListSignInMethodsMockHandler({ methods: ["github"] }),
      http.post("*/api/auth/sign-in/social", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ redirect: false });
      }),
    );
    const screen = await renderApp("/sign-in?redirect=%2Faccount");
    await screen.getByRole("button", { name: "Sign in with GitHub" }).click();
    await expect
      .poll(() => sent)
      .toEqual([expect.objectContaining({ errorCallbackURL: "/sign-in?redirect=%2Faccount" })]);
  });
});

describe("the sign-up page", () => {
  it("says to open the link of the email, where the focus was", async () => {
    worker.use(
      http.post("*/api/auth/sign-up/email", () =>
        HttpResponse.json({ token: null, user: sessionAs("user").user }),
      ),
    );
    const screen = await renderApp("/sign-up");
    await screen.getByLabelText("Name").fill("Ada");
    await screen.getByLabelText("Email").fill("ada@example.com");
    await screen.getByLabelText("Password").fill("correct horse battery staple");
    await screen.getByRole("button", { name: "Sign up" }).click();
    await expect.element(screen.getByRole("status")).toHaveFocus();
  });

  // feature:email
  it("says the address is confirmed, as its link signs no one in", async () => {
    const screen = await renderApp("/sign-in?confirmed=true");
    await expect.element(screen.getByRole("status")).toMatchTextContent(/address is confirmed/);
  });

  // Whatever the code: the account may also be gone, or the address taken again since.
  it.each(["TOKEN_EXPIRED", "USER_NOT_FOUND"])(
    "says what to do when the link of the email failed: %s",
    async (code) => {
      const screen = await renderApp(`/sign-in?confirmed=true&error=${code}`);
      await expect.element(screen.getByRole("alert")).toMatchTextContent(/has expired: sign in/);
      await expect.element(screen.getByText(/address is confirmed/)).not.toBeInTheDocument();
    },
  );
  // end feature:email
});

describe("the account page", () => {
  const ada = sessionAs("user");
  Object.assign(ada.user, { username: "ada", displayUsername: "ada" });

  function accountPage(...methods: ("email" | "username" | "github" | "passkey")[]) {
    return [
      getListSignInMethodsMockHandler({ methods }),
      http.get("*/api/auth/get-session", () => HttpResponse.json(ada)),
      http.get("*/api/auth/list-accounts", () =>
        HttpResponse.json([
          { id: "a1", providerId: "credential", accountId: "u1", userId: "u1", scopes: [] },
        ]),
      ),
    ];
  }

  it("saves what changed only, as the form checked it", async () => {
    const updates: unknown[] = [];
    worker.use(
      ...accountPage("email", "username"),
      http.post("*/api/auth/update-user", async ({ request }) => {
        updates.push(await request.json());
        return HttpResponse.json({ status: true });
      }),
    );
    const screen = await renderApp("/account");
    await screen.getByRole("button", { name: "Save" }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Saved.");
    expect(updates).toEqual([]);

    // The username, unchanged, may have changed in another tab since.
    await screen.getByLabelText("Name").fill(" Ada Lovelace ");
    await screen.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => updates).toEqual([{ name: "Ada Lovelace" }]);
  });

  it("keeps what is typed when a later check fails", async () => {
    let failed = 0;
    worker.use(...accountPage("email"));
    const screen = await renderApp("/account");
    await screen.getByLabelText("Name").fill("Ada Lovelace");
    worker.use(
      http.get("*/api/auth/list-accounts", () => {
        failed += 1;
        return new HttpResponse(null, { status: 503 });
      }),
    );
    // Back on the tab, TanStack Query checks again.
    window.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => failed).toBe(1);
    // Time for the failure to show, if it did.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect.element(screen.getByLabelText("Name")).toHaveValue("Ada Lovelace");
  });

  it("follows the user signed in in another tab, and acts for that one", async () => {
    let session = ada;
    // After the handlers of the page, which it comes before.
    worker.use(...accountPage("email"));
    worker.use(http.get("*/api/auth/get-session", () => HttpResponse.json(session)));
    const screen = await renderApp("/account");
    await expect.element(screen.getByText("ada@example.com")).toBeVisible();
    session = { ...ada, user: { ...ada.user, id: "u2", name: "Bob", email: "bob@example.com" } };
    // Signed in as Bob in another tab, which tells this one.
    authClient.$store.notify("$sessionSignal");
    await expect.element(screen.getByText("bob@example.com")).toBeVisible();
    await expect.element(screen.getByLabelText("Name")).toHaveValue("Bob");
  });

  it("gives the focus to the page once “Try again” loads it", async () => {
    let down = true;
    worker.use(...accountPage("email"));
    worker.use(
      http.get("*/api/auth/list-accounts", () =>
        down ? new HttpResponse(null, { status: 503 }) : HttpResponse.json([]),
      ),
    );
    const screen = await renderApp("/account");
    await expect.element(screen.getByText("Your account could not be loaded.")).toBeVisible();
    down = false;
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByLabelText("Name")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Your account" })).toHaveFocus();
  });

  it("gives the focus to its section once “Try again” loads it", async () => {
    let down = true;
    worker.use(...accountPage("email", "passkey"));
    worker.use(
      http.get("*/api/auth/passkey/list-user-passkeys", () =>
        down ? new HttpResponse(null, { status: 503 }) : HttpResponse.json([]),
      ),
    );
    const screen = await renderApp("/account");
    await expect.element(screen.getByText("Your passkeys could not be loaded.")).toBeVisible();
    down = false;
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByText(/No passkey yet/)).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Passkeys" })).toHaveFocus();
  });

  it("says to sign in again when a passkey asks a sign-in of the last day", async () => {
    worker.use(
      ...accountPage("email", "passkey"),
      http.get("*/api/auth/passkey/list-user-passkeys", () => HttpResponse.json([])),
      http.get("*/api/auth/passkey/generate-register-options", () =>
        HttpResponse.json(
          { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
          { status: 403 },
        ),
      ),
    );
    const screen = await renderApp("/account");
    await screen.getByRole("button", { name: "Add a passkey" }).click();
    await expect.element(screen.getByRole("alert")).toMatchTextContent(/sign in again/);
  });

  it("gives the focus to “Add a passkey” once a passkey is removed", async () => {
    let passkeys = [{ id: "p1", name: "Laptop", userId: "u1", credentialID: "c1", createdAt: now }];
    worker.use(
      ...accountPage("email", "passkey"),
      http.get("*/api/auth/passkey/list-user-passkeys", () => HttpResponse.json(passkeys)),
      http.post("*/api/auth/passkey/delete-passkey", () => {
        passkeys = [];
        return HttpResponse.json({ status: true });
      }),
    );
    const screen = await renderApp("/account");
    await screen.getByRole("button", { name: /^Remove Laptop/ }).click();
    await expect.element(screen.getByText(/No passkey yet/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Add a passkey" })).toHaveFocus();
  });

  it("keeps the username, which Better Auth cannot remove", async () => {
    const updates: unknown[] = [];
    worker.use(
      ...accountPage("email", "username"),
      http.post("*/api/auth/update-user", async ({ request }) => {
        updates.push(await request.json());
        return HttpResponse.json({ status: true });
      }),
    );
    const screen = await renderApp("/account");
    await screen.getByLabelText("Username").clear();
    await screen.getByRole("button", { name: "Save" }).click();
    await expect.element(screen.getByText("Enter a username.")).toBeVisible();
    expect(updates).toEqual([]);
  });

  it("comes back from a provider that failed to link, and says why", async () => {
    const sent: unknown[] = [];
    worker.use(
      ...accountPage("email", "github"),
      http.post("*/api/auth/link-social", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ redirect: false, url: "" });
      }),
    );
    const screen = await renderApp("/account?error=account_already_linked_to_different_user");
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("This account is linked to another user.");
    await screen.getByRole("button", { name: "Link GitHub" }).click();
    await expect
      .poll(() => sent)
      .toEqual([expect.objectContaining({ errorCallbackURL: "/account" })]);
    // Tried again: that failure is over.
    await expect
      .element(screen.getByText("This account is linked to another user."))
      .not.toBeInTheDocument();
  });
});

describe("the admin page", () => {
  it("searches in lowercase, as Better Auth stores the addresses", async () => {
    const searched: (string | null)[] = [];
    worker.use(
      http.get("*/api/auth/get-session", () => HttpResponse.json(sessionAs("admin"))),
      http.get("*/api/auth/admin/list-users", ({ request }) => {
        searched.push(new URL(request.url).searchParams.get("searchValue"));
        return HttpResponse.json({ users: [], total: 0 });
      }),
    );
    const screen = await renderApp("/admin");
    await screen.getByRole("searchbox", { name: "Search by email" }).fill("Ada@Example.com");
    await expect.poll(() => searched.at(-1)).toBe("ada@example.com");
  });

  it("changes the role of an account", async () => {
    const changes: { userId: string; role: string }[] = [];
    worker.use(
      http.get("*/api/auth/get-session", () => HttpResponse.json(sessionAs("admin"))),
      http.get("*/api/auth/admin/list-users", () =>
        HttpResponse.json({
          users: [
            sessionAs("admin").user,
            {
              ...sessionAs("user").user,
              id: "u2",
              name: "Bob",
              email: "bob@example.com",
              role: changes.at(-1)?.role ?? "user",
            },
          ],
          total: 2,
        }),
      ),
      http.post("*/api/auth/admin/set-role", async ({ request }) => {
        changes.push((await request.json()) as (typeof changes)[number]);
        return HttpResponse.json({ user: {} });
      }),
    );
    const screen = await renderApp("/admin");
    // Chosen, not yet saved: an arrow key on a select changes it on Windows.
    await screen.getByRole("combobox", { name: "Role of bob@example.com" }).selectOptions("admin");
    expect(changes).toEqual([]);
    const save = screen.getByRole("button", { name: "Save the role of bob@example.com" });
    await save.click();
    await expect.poll(() => changes).toEqual([{ userId: "u2", role: "admin" }]);
    // Saved, the button stays, with the focus.
    await expect.element(save).toBeDisabled();
    await expect.element(save).toHaveFocus();
    // An admin does not lock themself out.
    await expect
      .element(screen.getByRole("combobox", { name: "Role of ada@example.com" }))
      .not.toBeInTheDocument();
  });

  it("shows the role another admin saved meanwhile", async () => {
    let bob = "user";
    const user = sessionAs("user").user;
    worker.use(
      http.get("*/api/auth/get-session", () => HttpResponse.json(sessionAs("admin"))),
      http.get("*/api/auth/admin/list-users", () =>
        HttpResponse.json({
          users: [
            { ...user, id: "u2", role: bob, email: "bob@example.com" },
            { ...user, id: "u3", email: "eve@example.com" },
          ],
          total: 2,
        }),
      ),
      http.post("*/api/auth/admin/set-role", () => {
        // Another admin, as this one saves the role of Eve.
        bob = "admin";
        return HttpResponse.json({ user: {} });
      }),
    );
    const screen = await renderApp("/admin");
    await screen.getByRole("combobox", { name: "Role of eve@example.com" }).selectOptions("admin");
    await screen.getByRole("button", { name: "Save the role of eve@example.com" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "Role of bob@example.com" }))
      .toHaveValue("admin");
  });
});
