import { createTransport } from "nodemailer";

export { emailEnv } from "./env";

export interface Email {
  to: string;
  subject: string;
  /** Plain text: read everywhere, with no template to render (ADR 0013). */
  text: string;
}

/** Sends through SMTP_URL. A server that does not answer fails the send within seconds. */
export function createMailer({ SMTP_URL, EMAIL_FROM }: { SMTP_URL: string; EMAIL_FROM: string }) {
  const transport = createTransport({
    url: SMTP_URL,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  return {
    async send(email: Email) {
      await transport.sendMail({ from: EMAIL_FROM, ...email });
    },
    close() {
      transport.close();
    },
  };
}

export type Mailer = ReturnType<typeof createMailer>;
