import { articleCommands, runEffect } from "@delulu/client";
import type { Command } from "commander";
import { readJsonObject } from "./content.js";
import type { CliResult } from "./output.js";
import type { CommandContext } from "./runtime.js";

export function registerArticleCommands(
  program: Command,
  run: (
    handler: (context: CommandContext) => Promise<CliResult>
  ) => Promise<void>
) {
  const group = program
    .command("article")
    .description("Manage CMS drafts and publications");
  const execute = (
    message: string,
    action: (articles: ReturnType<typeof articleCommands>) => Promise<unknown>
  ) =>
    run(async ({ client, workspaceId }) => ({
      status: "ok",
      message,
      data: await action(
        articleCommands(client, runEffect, await workspaceId())
      ),
    }));
  const file = "Request JSON file or - for stdin";
  group
    .command("sites")
    .description("List CMS destinations and readiness")
    .action(() => execute("CMS sites", (api) => api.sites()));
  group
    .command("choices <connection-id>")
    .description(
      "List Shopify blogs, Wix authors or Webflow collections for a connected site"
    )
    .option(
      "--collection-id <id>",
      "Include field mappings for this Webflow collection"
    )
    .option("--wix-terms <kind>", "List Wix categories or tags")
    .option(
      "--offset <offset>",
      "Continue Wix discovery from the returned nextOffset"
    )
    .action((id: string, opts) =>
      execute("CMS destination choices", (api) =>
        api.destinationChoices(id, opts.collectionId, {
          wixTerms: opts.wixTerms,
          offset: opts.offset,
        })
      )
    );
  group
    .command("configure <connection-id>")
    .description(
      "Select a Shopify blog and author, Wix member or Webflow field mapping"
    )
    .requiredOption("--file <path>", file)
    .action((id: string, opts) =>
      execute("CMS destination configured", async (api) =>
        api.configureDestination(
          id,
          await readJsonObject(opts.file, "CMS destination")
        )
      )
    );
  group
    .command("list")
    .description("List draft revisions and receipts")
    .option("--cursor <cursor>", "Continue with nextCursor")
    .action(({ cursor }) => execute("Articles", (api) => api.list(cursor)));
  group
    .command("get <id>")
    .description("Read the draft and all publication receipts")
    .action((id: string) => execute("Article", (api) => api.get(id)));
  group
    .command("create")
    .description("Create a local draft with content and idempotencyKey")
    .requiredOption("--file <path>", file)
    .action((opts) =>
      execute("Draft created", async (api) =>
        api.create(await readJsonObject(opts.file, "Article"))
      )
    );
  group
    .command("save <id>")
    .description("Save content against expectedVersion")
    .requiredOption("--file <path>", file)
    .action((id: string, opts) =>
      execute("Draft saved", async (api) =>
        api.save(id, await readJsonObject(opts.file, "Article"))
      )
    );
  group
    .command("publish <id>")
    .description(
      "Queue a create or update with expectedVersion, connectionId, options, idempotencyKey and optional scheduledAt"
    )
    .requiredOption("--file <path>", file)
    .action((id: string, opts) =>
      execute("Publication receipt", async (api) =>
        api.publish(id, await readJsonObject(opts.file, "Article"))
      )
    );
  for (const action of ["cancel", "retry"] as const) {
    group
      .command(action + " <id> <publication-id>")
      .description(
        action === "cancel"
          ? "Cancel a queued publication"
          : "Retry a failed revision only after checking its receipt"
      )
      .action((id: string, publicationId: string) =>
        execute("Publication receipt", (api) => api[action](id, publicationId))
      );
  }
  group
    .command("reconcile <id> <publication-id> <remote-id>")
    .description("Verify an existing remote post for an uncertain delivery")
    .action((id: string, publicationId: string, remoteId: string) =>
      execute("Publication receipt", (api) =>
        api.reconcile(id, publicationId, remoteId)
      )
    );
}
