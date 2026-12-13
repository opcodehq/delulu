import { runEffect, webhookCommands } from "@delulu/client";
import type { Command } from "commander";
import type { CliResult } from "./output.js";
import { type CommandContext, usageError } from "./runtime.js";

export function registerWebhookCommands(
  program: Command,
  run: (
    handler: (context: CommandContext) => Promise<CliResult>
  ) => Promise<void>
) {
  const group = program
    .command("webhooks")
    .description(
      "Inspect and replay post.completed or analytics.completed deliveries"
    );
  const execute = (
    eventType: string,
    message: string,
    action: (api: ReturnType<typeof webhookCommands>) => Promise<unknown>
  ) =>
    run(async ({ client, workspaceId }) => ({
      status: "ok",
      message,
      data: await action(
        webhookCommands(client, runEffect, await workspaceId(), eventType)
      ),
    }));
  group
    .command("events <type>")
    .description("List accepted completion events")
    .option("--cursor <cursor>", "Continue with nextCursor")
    .action((type: string, { cursor }) =>
      execute(type, "Webhook events", (api) => api.events(cursor))
    );
  group
    .command("attempts <type> <event-id>")
    .description("List delivery attempts for an event")
    .option("--cursor <cursor>", "Continue with nextCursor")
    .action((type: string, eventId: string, { cursor }) =>
      execute(type, "Delivery attempts", (api) => api.attempts(eventId, cursor))
    );
  group
    .command("replay <type> <event-id> <attempt-id>")
    .description("Resend a failed delivery to its original endpoint")
    .option("--yes", "Confirm redelivery")
    .action((type: string, eventId: string, attemptId: string, { yes }) =>
      execute(
        type,
        "Replay accepted. Check attempts for delivery status.",
        (api) => {
          if (!yes) {
            throw usageError(
              "Inspect attempts for later successes, then confirm replay with --yes"
            );
          }
          return api.replay(eventId, attemptId);
        }
      )
    );
}
