import { channelCommands, runEffect } from "@delulu/client";
import type { Command } from "commander";
import { readJsonObject } from "./content.js";
import type { CliResult } from "./output.js";
import { type CommandContext, usageError } from "./runtime.js";

type Channels = ReturnType<typeof channelCommands>;
async function connect(api: Channels, provider: string) {
  const connectors = new Map([
    ["discord", api.connectDiscord],
    ["slack", api.connectSlack],
    ["telegram", api.connectTelegram],
  ]);
  const submit = connectors.get(provider);
  if (!submit) {
    throw usageError(
      "Unknown channel provider. Choose " + [...connectors.keys()].join(", ")
    );
  }
  const credentials = await readJsonObject("-", "Channel credentials");
  try {
    return await submit(credentials);
  } catch {
    // Provider failures and parse errors may include the supplied credential.
    throw new Error(
      "Channel connection failed. Check credentials and permissions, then list destinations before retrying."
    );
  }
}
export function registerChannelCommands(
  program: Command,
  run: (
    handler: (context: CommandContext) => Promise<CliResult>
  ) => Promise<void>
) {
  const group = program
    .command("channel")
    .description("Manage outbound channel messages and destinations");
  const execute = (
    message: string,
    action: (api: Channels) => Promise<unknown>
  ) =>
    run(async ({ client, workspaceId }) => ({
      status: "ok",
      message,
      data: await action(
        channelCommands(client, runEffect, await workspaceId())
      ),
    }));
  const file = "Request JSON file or - for stdin";
  group
    .command("destinations")
    .description("List connected accounts and verified destinations")
    .action(() => execute("Channel destinations", (api) => api.destinations()));
  group
    .command("connect <provider>")
    .description(
      "Connect Telegram, Discord or Slack using credential JSON on stdin"
    )
    .action((provider: string) =>
      execute("Channel connection", (api) => connect(api, provider))
    );
  group
    .command("add <connection-id>")
    .description("Verify a destination using chatId and optional threadId")
    .requiredOption("--file <path>", file)
    .action((id: string, opts) =>
      execute("Channel destination", async (api) =>
        api.addDestination(id, await readJsonObject(opts.file, "Destination"))
      )
    );
  group
    .command("remove <destination-id>")
    .description("Remove a destination and cancel its queued deliveries")
    .action((id: string) =>
      execute("Destination removal", (api) => api.removeDestination(id))
    );
  group
    .command("disconnect <connection-id>")
    .description(
      "Disconnect a channel credential and cancel all its queued deliveries"
    )
    .action((id: string) =>
      execute("Channel disconnection", (api) => api.disconnect(id))
    );
  group
    .command("list")
    .description("List drafts and delivery receipts")
    .option("--cursor <cursor>", "Continue with nextCursor")
    .action(({ cursor }) =>
      execute("Channel messages", (api) => api.list(cursor))
    );
  group
    .command("get <id>")
    .description("Read a draft and its delivery receipts")
    .action((id: string) => execute("Channel message", (api) => api.get(id)));
  group
    .command("create")
    .description("Create a local draft with content and idempotencyKey")
    .requiredOption("--file <path>", file)
    .action((opts) =>
      execute("Channel draft", async (api) =>
        api.create(await readJsonObject(opts.file, "Draft"))
      )
    );
  for (const [action, description] of [
    ["save", "Save new content against expectedVersion"],
    ["send", "Send a revision to destinationIds now or at scheduledAt"],
    ["edit", "Apply a saved revision to confirmed deliveries"],
  ] as const) {
    group
      .command(action + " <id>")
      .description(description)
      .requiredOption("--file <path>", file)
      .action((id: string, opts) =>
        execute("Channel " + action, async (api) =>
          api[action](id, await readJsonObject(opts.file, "Channel " + action))
        )
      );
  }
  for (const action of ["cancel", "retry"] as const) {
    group
      .command(action + " <id> <delivery-id>")
      .description(
        action === "cancel"
          ? "Cancel one queued delivery"
          : "Retry one confirmed failure"
      )
      .action((id: string, deliveryId: string) =>
        execute("Delivery receipt", (api) => api[action](id, deliveryId))
      );
  }
  group
    .command("resolve <id> <delivery-id>")
    .description(
      "Record a verified sent or not_sent outcome after inspecting the destination"
    )
    .requiredOption("--file <path>", file)
    .action((id: string, deliveryId: string, opts) =>
      execute("Delivery receipt", async (api) =>
        api.resolve(
          id,
          deliveryId,
          await readJsonObject(opts.file, "Resolution")
        )
      )
    );
}
