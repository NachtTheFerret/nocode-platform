import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { Client, Events } from "discord.js";

/**
 * discord.js turns a command that fails (Discord refusing a reply, the database down) into an
 * "error" event of the client, and Node stops a process whose "error" event has no listener.
 * This one logs the error, and the bot keeps serving the other commands.
 */
@Injectable()
export class ClientErrors implements OnModuleInit {
  private readonly logger = new Logger(ClientErrors.name);

  constructor(private readonly client: Client) {}

  onModuleInit() {
    this.client.on(Events.Error, (error) => this.logger.error(error));
  }
}
