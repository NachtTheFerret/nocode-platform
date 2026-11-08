// The emails that Mailpit (docker/compose.yaml) caught, for the tests.
const MAILPIT = "http://localhost:8025/api/v1";

export interface CaughtEmail {
  /** Tells apart two emails of the same text. */
  id: string;
  from: string;
  to: string[];
  subject: string;
  /** With the line breaks of the text sent: SMTP carries CRLF. */
  text: string;
}

interface MailpitAddress {
  Address: string;
}

async function get<T>(path: string) {
  const response = await fetch(`${MAILPIT}${path}`);
  if (!response.ok) {
    throw new Error(`Mailpit answered ${response.status} to ${path}`);
  }
  return (await response.json()) as T;
}

/**
 * The latest email to `to`, waited for, as sending may still be under way; with `after`, one
 * newer than the email of that id.
 */
export async function waitForEmail(
  to: string,
  { after }: { after?: string } = {},
): Promise<CaughtEmail> {
  const timeout = 5000;
  const deadline = Date.now() + timeout;
  const query = encodeURIComponent(`to:"${to}"`);
  for (;;) {
    const { messages } = await get<{ messages: { ID: string }[] }>(
      `/search?query=${query}&limit=1`,
    );
    if (messages[0] && messages[0].ID !== after) {
      const message = await get<{
        From: MailpitAddress;
        To: MailpitAddress[];
        Subject: string;
        Text: string;
      }>(`/message/${messages[0].ID}`);
      return {
        id: messages[0].ID,
        from: message.From.Address,
        to: message.To.map((address) => address.Address),
        subject: message.Subject,
        text: message.Text.replaceAll("\r\n", "\n"),
      };
    }
    if (Date.now() > deadline) {
      throw new Error(`No email to ${to} within ${timeout} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The first link of an email, as its reader would follow it. */
export function linkOf({ text }: CaughtEmail) {
  const link = /https?:\/\/\S+/.exec(text)?.[0];
  if (!link) {
    throw new Error(`No link in: ${text}`);
  }
  return new URL(link);
}
