import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const destination = {
  id: "destination_news",
  connectionId: "connection_bot",
  provider: "telegram",
  kind: "channel",
  title: "Launch news",
  remoteChatId: "-1001234567890",
  remoteThreadId: null,
  canEdit: true,
  verifiedAt: "2026-12-08T12:00:00.000Z",
} as const;

test("composes markdown, saves a revision and sends it to a chosen destination", async ({
  page,
}) => {
  await page.addInitScript((value) => {
    window.fixtureConfig = {
      channelConnections: [
        {
          id: "connection_bot",
          workspaceId: "workspace_a",
          provider: "telegram",
          name: "@launch_bot",
          connectedAt: "2026-12-08T12:00:00.000Z",
        },
      ],
      channelDestinations: [value],
    };
  }, destination);
  await page.goto("/channel-messages");
  await expect(
    page.getByText("No channel messages yet.", { exact: true })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "New channel message", exact: true })
    .click();
  await page
    .getByLabel("Message text", { exact: true })
    .fill("**Launch** is live");
  await expect(
    page.getByText("14 / 4096 characters on Telegram", { exact: true })
  ).toBeVisible();
  const save = page.getByRole("button", { name: "Save message", exact: true });
  expect((await save.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await save.click();
  await expect(
    page.getByText("Draft revision 1", { exact: true })
  ).toBeVisible();
  const send = page.getByRole("button", { name: "Send message", exact: true });
  await expect(send).toBeDisabled();
  await page.getByLabel("Launch news · channel", { exact: true }).check();
  await page.getByLabel("Send silently (no notification)").check();
  expect((await send.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await send.click();
  await expect(
    page.getByText("Launch news · Send · revision 1 · Scheduled", {
      exact: true,
    })
  ).toBeVisible();
  const writes = await page.evaluate(() => window.fixtureConfig?.channelWrites);
  expect(writes).toHaveLength(2);
  expect(writes?.[0]).toMatchObject({
    method: "POST",
    body: { content: { text: "**Launch** is live", format: "markdown" } },
  });
  expect(writes?.[1]).toMatchObject({
    method: "POST",
    path: "/v1/workspaces/workspace_a/channel-messages/message_1/deliveries",
    body: {
      expectedVersion: 1,
      destinationIds: ["destination_news"],
      options: { disableLinkPreview: false, silent: true },
    },
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
});

test("connects a bot and adds a destination without echoing the token", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {};
  });
  await page.goto("/channel-messages");
  await expect(
    page.getByText("No destinations yet.", { exact: true })
  ).toBeVisible();
  await page
    .getByLabel("Bot token from BotFather", { exact: true })
    .fill("123456:AAH-browser_fixture_token_value");
  await page.getByRole("button", { name: "Connect bot", exact: true }).click();
  await expect(
    page.getByText("Bot @launch_bot", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByLabel("Bot token from BotFather", { exact: true })
  ).toHaveValue("");
  await page
    .getByLabel("Channel or group (@username or numeric ID)", { exact: true })
    .fill("@launchnews");
  await page
    .getByRole("button", { name: "Add destination", exact: true })
    .click();
  await expect(
    page.getByText("@launchnews · channel", { exact: true })
  ).toBeVisible();
});

test("viewers can read messages but get no compose or send controls", async ({
  page,
}) => {
  await page.addInitScript((value) => {
    window.fixtureConfig = {
      team: { role: "viewer", publicShareLinks: false },
      channelDestinations: [value],
      channelMessages: [
        {
          id: "message_existing",
          workspaceId: "workspace_a",
          draftVersion: 1,
          draftRevisionId: "revision_1",
          content: {
            text: "Existing message",
            format: "plain_text",
            media: [],
          },
          deliveries: [],
          createdAt: "2026-12-08T12:00:00.000Z",
          updatedAt: "2026-12-08T12:00:00.000Z",
        },
      ],
    };
  }, destination);
  await page.goto("/channel-messages");
  await page
    .getByLabel("Message", { exact: true })
    .selectOption("message_existing");
  await expect(
    page.getByText("Nothing sent yet.", { exact: false })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New channel message" })
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(
    0
  );
});

test("hosted installations without the feature explain why it is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { channelMessagesUnavailable: true };
  });
  await page.goto("/channel-messages");
  await expect(
    page.getByText(
      "Channel messages are not available on this installation yet",
      { exact: true }
    )
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New channel message", exact: true })
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "Connect bot" })).toHaveCount(
    0
  );
});

test("connects a Discord webhook without exposing its secret or offering Telegram topics", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {};
  });
  await page.goto("/channel-messages");
  const field = page.getByLabel("Discord webhook URL");
  await field.fill(
    "https://discord.com/api/webhooks/123456789012345678/browser_fixture_webhook_token_only"
  );
  await page.getByRole("button", { name: "Connect webhook" }).click();
  await expect(
    page.getByText("Discord webhook Launch Discord", { exact: true })
  ).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(page.getByLabel("Topic ID (optional)")).toHaveCount(0);
  await page
    .getByLabel("Discord channel ID", { exact: true })
    .fill("234567890123456789");
  await page.getByRole("button", { name: "Add destination" }).click();
  await expect(
    page.getByText("234567890123456789 · channel", { exact: true })
  ).toBeVisible();
});

test("connects a Slack bot without exposing its secret or offering Telegram topics", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {};
  });
  await page.goto("/channel-messages");
  const field = page.getByLabel("Slack bot token");
  await field.fill("xoxb-fixture-slack-token-only");
  await page.getByRole("button", { name: "Connect Slack" }).click();
  await expect(
    page.getByText("Slack workspace Launch Slack", { exact: true })
  ).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(page.getByLabel("Topic ID (optional)")).toHaveCount(0);
  await page
    .getByLabel("Slack channel ID", { exact: true })
    .fill("C0123456789");
  await page.getByRole("button", { name: "Add destination" }).click();
  await expect(
    page.getByText("C0123456789 · channel", { exact: true })
  ).toBeVisible();
});

test("opens page two and keeps typing after a save while the new first page is delayed", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      channelMessages: Array.from({ length: 101 }, (_, index) => ({
        id: "message_" + index,
        workspaceId: "workspace_a",
        draftVersion: 1,
        draftRevisionId: "rev_" + index,
        content: {
          text: "Draft " + index,
          format: "plain_text" as const,
          media: [],
        },
        deliveries: [],
        createdAt: "2026-12-08T12:00:00.000Z",
        updatedAt: "2026-12-08T12:00:00.000Z",
      })),
    };
  });
  await page.goto("/channel-messages");
  const select = page.getByLabel("Message", { exact: true });
  await page.getByRole("button", { name: "Older messages" }).click();
  await select.selectOption("message_100");
  const text = page.getByRole("textbox", { name: "Message text", exact: true });
  await expect(text).toHaveValue("Draft 100");
  await expect(
    page.getByRole("button", { name: "Newer messages" })
  ).toBeVisible();
  await text.fill("Saved");
  await page.evaluate(() => {
    window.fixtureConfig!.holdChannelList = true;
  });
  await page.getByRole("button", { name: "Save message", exact: true }).click();
  await expect(
    page.getByText("Draft revision 2", { exact: true })
  ).toBeVisible();
  await text.fill("Still typing");
  await page.evaluate(() => {
    window.fixtureConfig!.holdChannelList = false;
    window.dispatchEvent(new Event("fixture:release-channel-list"));
  });
  await expect(select.locator("option")).toHaveCount(101);
  await expect(select).toHaveValue("message_100");
  await expect(text).toHaveValue("Still typing");
});

test("shows the selected revision and keeps recovery inputs separate across two unknown sends", async ({
  page,
}) => {
  await page.addInitScript((value) => {
    const time = "2026-12-08T12:00:00.000Z";
    window.fixtureConfig = {
      channelDestinations: [
        value,
        { ...value, id: "elsewhere", title: "Elsewhere" },
      ],
      channelMessages: [
        {
          id: "message_test",
          workspaceId: "workspace_a",
          draftVersion: 2,
          draftRevisionId: "rev2",
          content: { text: "Newer draft", format: "plain_text", media: [] },
          createdAt: time,
          updatedAt: time,
          deliveries: [value.id, "elsewhere"].map((destinationId, index) => ({
            id: "send_" + index,
            messageId: "message_test",
            destinationId,
            revisionId: "rev1",
            revisionNumber: 1,
            operation: "send" as const,
            sendDeliveryId: null,
            options: {},
            status: "unknown" as const,
            remoteMessageIds: [],
            remoteUrl: null,
            error: null,
            updatedAt: time,
            scheduledAt: time,
            selectedContent: {
              text: "Earlier **release**",
              format: "markdown" as const,
              media: [],
            },
          })),
        },
      ],
    };
  }, destination);
  await page.goto("/channel-messages");
  await page
    .getByLabel("Message", { exact: true })
    .selectOption("message_test");
  const inputs = page.getByLabel("message ID", { exact: false });
  await inputs.first().fill("172");
  await expect(inputs.last()).toHaveValue("");
  const applied = page.getByRole("button", {
    name: "It was applied",
    exact: true,
  });
  await expect(applied.last()).toBeDisabled();
  await expect(
    page.getByText("Earlier **release**", { exact: true })
  ).toHaveCount(2);
  await inputs.last().fill("284");
  await applied.first().click();
  await expect(inputs).toHaveCount(1);
  await expect(inputs).toHaveValue("284");
  expect(
    await page.evaluate(() => window.fixtureConfig?.channelWrites?.at(-1))
  ).toMatchObject({
    path: "/v1/workspaces/workspace_a/channel-messages/message_test/deliveries/send_0/resolve",
    body: { outcome: "sent", remoteMessageId: "172" },
  });
});

test("shows exact provider IDs in delivery order only for confirmed operations", async ({
  page,
}) => {
  await page.addInitScript((value) => {
    const time = value.verifiedAt;
    window.fixtureConfig = {
      channelDestinations: [
        value,
        { ...value, id: "chat", provider: "slack", title: "Team" },
      ],
      channelMessages: [
        {
          id: "message_history",
          workspaceId: "workspace_a",
          draftVersion: 1,
          draftRevisionId: "rev1",
          content: { text: "Release", format: "plain_text", media: [] },
          createdAt: time,
          updatedAt: time,
          deliveries: [
            ["983", "984"],
            ["1734567890.123450"],
            ["F023ABC", "F012XYZ"],
            ["1392233720368547758"],
            ["stale"],
          ].map((remoteMessageIds, index) => ({
            id: "delivery_" + index,
            messageId: "message_history",
            destinationId:
              [value.id, "chat", "chat", "removed", "removed"][index] ??
              value.id,
            revisionId: "rev1",
            revisionNumber: 1,
            operation: index === 4 ? ("edit" as const) : ("send" as const),
            sendDeliveryId: index === 4 ? "delivery_3" : null,
            options: {},
            status: index === 4 ? ("failed" as const) : ("succeeded" as const),
            remoteMessageIds,
            remoteUrl: null,
            error: null,
            scheduledAt: time,
            updatedAt: time,
          })),
        },
      ],
    };
  }, destination);
  await page.goto("/channel-messages");
  await page
    .getByLabel("Message", { exact: true })
    .selectOption("message_history");
  const receipts = page.getByRole("list", { name: "Provider IDs" });
  await expect(receipts).toHaveCount(4, { timeout: 4000 });
  await expect(receipts.getByRole("listitem")).toHaveText([
    "983",
    "984",
    "1734567890.123450",
    "F023ABC",
    "F012XYZ",
    "1392233720368547758",
  ]);
  await expect(page.getByText("stale", { exact: true })).toHaveCount(0);
  await receipts.last().scrollIntoViewIfNeeded();
  expect(
    await receipts.evaluateAll((lists) =>
      lists.every((list) => list.scrollWidth <= list.clientWidth)
    )
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("channel-receipts.png"),
  });
});
