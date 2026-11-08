import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createMailer, emailEnv } from "./index";
import { waitForEmail } from "./testing";

describe("createMailer", () => {
  it("sends a plain text email from EMAIL_FROM", async () => {
    const mailer = createMailer({ ...emailEnv(), EMAIL_FROM: "Tests <sender@example.test>" });
    const to = `${randomUUID()}@example.com`;
    await mailer.send({ to, subject: "Welcome", text: "First line\nSecond line" });
    mailer.close();
    expect(await waitForEmail(to)).toMatchObject({
      from: "sender@example.test",
      to: [to],
      subject: "Welcome",
      text: "First line\nSecond line\n",
    });
  });

  it("fails the send when nothing listens at SMTP_URL", async () => {
    const mailer = createMailer({ SMTP_URL: "smtp://127.0.0.1:1", EMAIL_FROM: "a@example.com" });
    await expect(
      mailer.send({ to: "b@example.com", subject: "Lost", text: "Never sent" }),
    ).rejects.toThrow(/ECONNREFUSED/);
    mailer.close();
  }, 1000);
});
