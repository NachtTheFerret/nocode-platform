import { Logger } from "@nestjs/common";
import { Client, Events } from "discord.js";
import { afterEach, expect, it, vi } from "vitest";

import { ClientErrors } from "#src/client-errors";

// A real client, never logged in: what matters is how it handles a failing listener.
const client = new Client({ intents: [] });

afterEach(async () => {
  vi.restoreAllMocks();
});

it("logs a command that fails instead of stopping the bot", async () => {
  const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
  new ClientErrors(client).onModuleInit();
  // What necord does: the listener returns the promise of the command, here rejected as
  // Discord rejects a reply over 2000 characters.
  client.on(Events.InteractionCreate, async () => {
    throw new Error("Invalid Form Body");
  });

  client.emit(Events.InteractionCreate, {} as never);

  await vi.waitFor(() =>
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: "Invalid Form Body" })),
  );
  await client.destroy();
});
